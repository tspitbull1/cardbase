package com.guppylm.cardbase.nativeapp.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import com.guppylm.cardbase.nativeapp.R
import com.guppylm.cardbase.nativeapp.data.CardRepository
import com.guppylm.cardbase.nativeapp.data.ImageCacheManager
import com.guppylm.cardbase.nativeapp.data.PrefsStore
import com.guppylm.cardbase.nativeapp.data.WidgetLayoutCalculator
import com.guppylm.cardbase.nativeapp.data.WidgetSizeTier
import com.guppylm.cardbase.nativeapp.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class GuppyCardWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        val pending = goAsync()
        scope.launch {
            try {
                for (widgetId in appWidgetIds) {
                    updateSingleWidget(context, appWidgetManager, widgetId, advanceToNext = false)
                }
            } finally {
                pending.finish()
            }
        }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle
    ) {
        val pending = goAsync()
        scope.launch {
            try {
                updateSingleWidget(context, appWidgetManager, appWidgetId, advanceToNext = false)
            } finally {
                pending.finish()
            }
        }
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val prefs = PrefsStore(context)
        for (id in appWidgetIds) {
            prefs.clearWidgetFilter(id)
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val manager = AppWidgetManager.getInstance(context)

        when (intent.action) {
            ACTION_NEXT_CARD -> if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                val pending = goAsync()
                scope.launch {
                    try {
                        updateSingleWidget(context, manager, widgetId, advanceToNext = true)
                    } finally {
                        pending.finish()
                    }
                }
            }
            ACTION_TOGGLE_FAV -> if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                val pending = goAsync()
                scope.launch {
                    try {
                        val prefs = PrefsStore(context)
                        prefs.getWidgetCardId(widgetId)?.let { prefs.toggleFavorite(it) }
                        updateSingleWidget(context, manager, widgetId, advanceToNext = false)
                    } finally {
                        pending.finish()
                    }
                }
            }
            ACTION_REFRESH_ALL -> {
                val pending = goAsync()
                scope.launch {
                    try {
                        val ids = manager.getAppWidgetIds(ComponentName(context, GuppyCardWidgetProvider::class.java))
                        for (id in ids) {
                            updateSingleWidget(context, manager, id, advanceToNext = true)
                        }
                    } finally {
                        pending.finish()
                    }
                }
            }
        }
    }

    companion object {
        const val ACTION_NEXT_CARD = "com.guppylm.cardbase.ACTION_NEXT_CARD"
        const val ACTION_TOGGLE_FAV = "com.guppylm.cardbase.ACTION_TOGGLE_FAV"
        const val ACTION_REFRESH_ALL = "com.guppylm.cardbase.ACTION_REFRESH_ALL"

        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        fun refreshAllWidgets(context: Context) {
            val intent = Intent(context, GuppyCardWidgetProvider::class.java).apply {
                action = ACTION_REFRESH_ALL
            }
            context.sendBroadcast(intent)
        }

        fun updateSingleWidget(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetId: Int,
            advanceToNext: Boolean
        ) {
            val repo = CardRepository(context)
            val prefs = repo.prefs
            val imageCache = ImageCacheManager(context)
            val filter = prefs.getFilter(appWidgetId)

            val options = appWidgetManager.getAppWidgetOptions(appWidgetId)
            val minW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 140)
            val minH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 180)
            val tier = WidgetLayoutCalculator.resolveTier(minW, minH)

            val currentId = prefs.getWidgetCardId(appWidgetId)
            val card = try {
                if (!advanceToNext && currentId != null) {
                    repo.getCardById(currentId) ?: repo.getRandomCard(filter, null)
                } else {
                    repo.getRandomCard(filter, currentId)
                }
            } catch (_: Exception) {
                null
            }

            if (card != null) {
                prefs.setWidgetCardId(appWidgetId, card.id)
            }

            val layoutRes = when (tier) {
                WidgetSizeTier.COMPACT_1X1 -> R.layout.widget_compact_1x1
                WidgetSizeTier.MEDIUM_CARD -> R.layout.widget_medium
                WidgetSizeTier.EXPANDED_FULL -> R.layout.widget_expanded
            }

            val views = RemoteViews(context.packageName, layoutRes)

            val nextIntent = Intent(context, GuppyCardWidgetProvider::class.java).apply {
                action = ACTION_NEXT_CARD
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            }
            val nextPi = PendingIntent.getBroadcast(
                context,
                appWidgetId * 10 + 1,
                nextIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val openAppIntent = Intent(context, MainActivity::class.java).apply {
                if (card != null) putExtra("card_id", card.id)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val openAppPi = PendingIntent.getActivity(
                context,
                appWidgetId * 10 + 2,
                openAppIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            if (card != null) {
                val (reqW, reqH) = WidgetLayoutCalculator.targetBitmapPixels(tier)
                val bmp = imageCache.loadDownsampledBitmap(card.id, reqW, reqH, preferHiRes = tier == WidgetSizeTier.EXPANDED_FULL)
                if (bmp != null) {
                    views.setImageViewBitmap(R.id.widget_card_image, bmp)
                } else {
                    views.setImageViewResource(R.id.widget_card_image, R.mipmap.ic_launcher)
                }

                views.setTextViewText(R.id.widget_title, card.displayTitle)
                views.setViewVisibility(
                    R.id.widget_title,
                    if (filter.showOverlay || tier == WidgetSizeTier.EXPANDED_FULL) View.VISIBLE else View.GONE
                )

                if (tier != WidgetSizeTier.COMPACT_1X1) {
                    views.setTextViewText(R.id.widget_subtitle, card.subtitleLine)
                    views.setOnClickPendingIntent(R.id.widget_btn_next, nextPi)
                    views.setOnClickPendingIntent(R.id.widget_card_image, openAppPi)
                } else {
                    // У 1×1 комірці клік по картці одразу перемикає наступну картку
                    views.setOnClickPendingIntent(R.id.widget_root, nextPi)
                }

                if (tier == WidgetSizeTier.EXPANDED_FULL) {
                    views.setTextViewText(R.id.widget_body, card.bodyText)
                    views.setTextViewText(R.id.widget_btn_fav, if (card.isFavorite) "★" else "☆")

                    val favIntent = Intent(context, GuppyCardWidgetProvider::class.java).apply {
                        action = ACTION_TOGGLE_FAV
                        putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                    }
                    val favPi = PendingIntent.getBroadcast(
                        context,
                        appWidgetId * 10 + 3,
                        favIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                    )
                    views.setOnClickPendingIntent(R.id.widget_btn_fav, favPi)

                    val cfgIntent = Intent(context, WidgetConfigActivity::class.java).apply {
                        putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                        flags = Intent.FLAG_ACTIVITY_NEW_TASK
                    }
                    val cfgPi = PendingIntent.getActivity(
                        context,
                        appWidgetId * 10 + 4,
                        cfgIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                    )
                    views.setOnClickPendingIntent(R.id.widget_btn_settings, cfgPi)
                }
            } else {
                views.setTextViewText(R.id.widget_title, "GuppyCard")
                views.setOnClickPendingIntent(R.id.widget_root, openAppPi)
            }

            appWidgetManager.updateAppWidget(appWidgetId, views)
            WidgetRotationWorker.schedule(context, filter.switchIntervalSec)
        }
    }
}
