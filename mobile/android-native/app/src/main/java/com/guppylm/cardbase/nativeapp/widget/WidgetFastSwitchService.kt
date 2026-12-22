package com.guppylm.cardbase.nativeapp.widget

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.guppylm.cardbase.nativeapp.R
import com.guppylm.cardbase.nativeapp.data.CardRecord
import com.guppylm.cardbase.nativeapp.data.CardRepository
import com.guppylm.cardbase.nativeapp.data.ImageCacheManager
import com.guppylm.cardbase.nativeapp.data.PrefsStore
import com.guppylm.cardbase.nativeapp.data.WidgetLayoutCalculator
import com.guppylm.cardbase.nativeapp.data.WidgetSizeTier
import com.guppylm.cardbase.nativeapp.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap

/**
 * Енергоефективний Foreground Service для швидкого перемикання віджетів (1 / 2 / 5 / 10 / 30 с / 1 / 5 хв).
 * Повністю ставить таймер на паузу при вимкненому екрані -> 0% зайвої витрати батареї у сні.
 */
class WidgetFastSwitchService : Service() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var tickJob: Job? = null
    private val lastUpdateMs = ConcurrentHashMap<Int, Long>()
    private val prefetched = ConcurrentHashMap<Int, Pair<CardRecord, Bitmap?>>()
    private val prefetchingIds = ConcurrentHashMap.newKeySet<Int>()

    @Volatile
    private var screenInteractive = true

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.action) {
                Intent.ACTION_SCREEN_OFF -> screenInteractive = false
                Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT -> screenInteractive = true
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        screenInteractive = pm?.isInteractive ?: true

        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        ContextCompat.registerReceiver(this, screenReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_FAST_SWITCH) {
            resetFastIntervalsToManual()
            stopSelf()
            return START_NOT_STICKY
        }

        val minInterval = findMinFastIntervalSec(this)
        if (minInterval == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        val notification = buildNotification(minInterval)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(NOTIF_ID, notification)
            }
        } catch (_: Exception) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (tickJob?.isActive != true) {
            tickJob = serviceScope.launch { runLoop() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        tickJob?.cancel()
        serviceScope.cancel()
        try {
            unregisterReceiver(screenReceiver)
        } catch (_: Exception) {
        }
        super.onDestroy()
    }

    private suspend fun runLoop() {
        val manager = AppWidgetManager.getInstance(applicationContext)
        val prefs = PrefsStore(applicationContext)

        while (serviceScope.isActive) {
            if (!screenInteractive) {
                delay(1000L)
                continue
            }

            val ids = manager.getAppWidgetIds(ComponentName(applicationContext, GuppyCardWidgetProvider::class.java))
            if (ids.isEmpty()) {
                stopSelf()
                return
            }

            val fastWidgets = mutableListOf<Pair<Int, Int>>()
            for (id in ids) {
                val sec = prefs.getFilter(id).switchIntervalSec
                if (sec in 1..899) {
                    fastWidgets.add(id to sec)
                }
            }
            if (fastWidgets.isEmpty()) {
                stopSelf()
                return
            }

            val now = System.currentTimeMillis()
            val minIntervalMs = fastWidgets.minOf { it.second } * 1000L

            for ((widgetId, intervalSec) in fastWidgets) {
                val intervalMs = intervalSec * 1000L
                val prev = lastUpdateMs[widgetId] ?: 0L
                if (now - prev >= intervalMs) {
                    lastUpdateMs[widgetId] = now
                    val pre = prefetched.remove(widgetId)
                    try {
                        GuppyCardWidgetProvider.updateSingleWidget(
                            context = applicationContext,
                            appWidgetManager = manager,
                            appWidgetId = widgetId,
                            advanceToNext = true,
                            preloaded = pre
                        )
                    } catch (_: Exception) {
                    }
                    schedulePrefetch(widgetId, manager)
                } else if (!prefetched.containsKey(widgetId)) {
                    schedulePrefetch(widgetId, manager)
                }
            }

            val sleepMs = (minIntervalMs / 2L).coerceIn(250L, 1000L)
            delay(sleepMs)
        }
    }

    private fun schedulePrefetch(widgetId: Int, manager: AppWidgetManager) {
        if (!prefetchingIds.add(widgetId)) return
        serviceScope.launch {
            try {
                val repo = CardRepository(applicationContext)
                val filter = repo.prefs.getFilter(widgetId)
                val currentId = repo.prefs.getWidgetCardId(widgetId)
                val card = repo.getRandomCard(filter, currentId) ?: return@launch
                val options = manager.getAppWidgetOptions(widgetId)
                val isLand = applicationContext.resources.configuration.orientation ==
                    android.content.res.Configuration.ORIENTATION_LANDSCAPE
                val (wDp, hDp) = WidgetLayoutCalculator.resolveWidgetDp(options, isLand)
                val tier = WidgetLayoutCalculator.resolveTier(wDp, hDp)
                val (reqW, reqH) = WidgetLayoutCalculator.targetBitmapPixels(tier)
                val bmp = ImageCacheManager(applicationContext).loadDownsampledBitmap(
                    card.id,
                    reqW,
                    reqH,
                    preferHiRes = tier == WidgetSizeTier.EXPANDED_PORTRAIT || tier == WidgetSizeTier.EXPANDED_LANDSCAPE
                )
                prefetched[widgetId] = card to bmp
            } catch (_: Exception) {
            } finally {
                prefetchingIds.remove(widgetId)
            }
        }
    }

    private fun resetFastIntervalsToManual() {
        val prefs = PrefsStore(applicationContext)
        val manager = AppWidgetManager.getInstance(applicationContext)
        val ids = manager.getAppWidgetIds(ComponentName(applicationContext, GuppyCardWidgetProvider::class.java))
        for (id in ids) {
            val f = prefs.getFilter(id)
            if (f.switchIntervalSec in 1..899) {
                val targetId = if (prefs.hasWidgetFilter(id)) id else null
                prefs.saveFilter(f.copy(switchIntervalSec = 0), targetId)
            }
        }
        val gf = prefs.getFilter(null)
        if (gf.switchIntervalSec in 1..899) {
            prefs.saveFilter(gf.copy(switchIntervalSec = 0), null)
        }
        GuppyCardWidgetProvider.refreshAllWidgets(applicationContext, advanceToNext = false)
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "Слайдшоу віджетів GuppyCard",
                NotificationManager.IMPORTANCE_MIN
            ).apply {
                description = "Показ інтервалу швидкого перемикання карток на віджеті"
                setShowBadge(false)
                enableVibration(false)
                setSound(null, null)
            }
            nm.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(intervalSec: Int): Notification {
        val openPi = PendingIntent.getActivity(
            this,
            901,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stopPi = PendingIntent.getService(
            this,
            902,
            Intent(this, WidgetFastSwitchService::class.java).apply {
                action = ACTION_STOP_FAST_SWITCH
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val intervalLabel = if (intervalSec < 60) "$intervalSec с" else "${intervalSec / 60} хв"
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("GuppyCard: слайдшоу віджетів")
            .setContentText("Автоперемикання карток: кожні $intervalLabel (пауза при вимкненому екрані)")
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(openPi)
            .addAction(0, "⏹️ Зупинити", stopPi)
            .build()
    }

    companion object {
        const val ACTION_STOP_FAST_SWITCH = "com.guppylm.cardbase.ACTION_STOP_FAST_SWITCH"
        private const val CHANNEL_ID = "guppy_slideshow"
        private const val NOTIF_ID = 4107

        fun findMinFastIntervalSec(context: Context): Int? {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, GuppyCardWidgetProvider::class.java))
            if (ids.isEmpty()) return null
            val prefs = PrefsStore(context)
            return ids.map { prefs.getFilter(it).switchIntervalSec }
                .filter { it in 1..899 }
                .minOrNull()
        }

        fun sync(context: Context) {
            val appCtx = context.applicationContext
            val minFast = findMinFastIntervalSec(appCtx)
            if (minFast != null) {
                try {
                    val intent = Intent(appCtx, WidgetFastSwitchService::class.java)
                    ContextCompat.startForegroundService(appCtx, intent)
                } catch (_: Exception) {
                    // Android 12+ може заблокувати старт FGS із фону; запуститься при відкритті налаштувань/застосунку
                }
            } else {
                stop(appCtx)
            }
        }

        fun stop(context: Context) {
            try {
                context.applicationContext.stopService(Intent(context.applicationContext, WidgetFastSwitchService::class.java))
            } catch (_: Exception) {
            }
        }
    }
}
