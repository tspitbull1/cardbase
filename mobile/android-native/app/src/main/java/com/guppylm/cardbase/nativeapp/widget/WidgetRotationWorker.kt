package com.guppylm.cardbase.nativeapp.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.guppylm.cardbase.nativeapp.data.PrefsStore
import java.util.concurrent.TimeUnit

class WidgetRotationWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val manager = AppWidgetManager.getInstance(applicationContext)
        val prefs = PrefsStore(applicationContext)
        val ids = manager.getAppWidgetIds(
            ComponentName(applicationContext, GuppyCardWidgetProvider::class.java)
        )
        for (id in ids) {
            val interval = prefs.getFilter(id).switchIntervalSec
            if (interval >= 900) {
                GuppyCardWidgetProvider.updateSingleWidget(
                    context = applicationContext,
                    appWidgetManager = manager,
                    appWidgetId = id,
                    advanceToNext = true
                )
            }
        }
        return Result.success()
    }

    companion object {
        private const val WORK_NAME = "guppycard_widget_rotation"

        fun schedule(context: Context, intervalSeconds: Int) {
            val appCtx = context.applicationContext
            WidgetFastSwitchService.sync(appCtx)

            val wm = WorkManager.getInstance(appCtx)
            val manager = AppWidgetManager.getInstance(appCtx)
            val ids = manager.getAppWidgetIds(ComponentName(appCtx, GuppyCardWidgetProvider::class.java))
            val prefs = PrefsStore(appCtx)

            val slowMinutes = if (ids.isNotEmpty()) {
                ids.map { prefs.getFilter(it).switchIntervalSec }
                    .filter { it >= 900 }
                    .minOrNull()
                    ?.let { (it / 60L).coerceAtLeast(15L) }
            } else if (intervalSeconds >= 900) {
                (intervalSeconds / 60L).coerceAtLeast(15L)
            } else {
                null
            }

            if (slowMinutes == null) {
                wm.cancelUniqueWork(WORK_NAME)
                return
            }

            val request = PeriodicWorkRequestBuilder<WidgetRotationWorker>(slowMinutes, TimeUnit.MINUTES)
                .build()
            wm.enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.UPDATE,
                request
            )
        }

        fun schedulePeriodic(context: Context) {
            val appCtx = context.applicationContext
            val fallbackInterval = PrefsStore(appCtx).getFilter(null).switchIntervalSec
            schedule(appCtx, fallbackInterval)
        }

        fun cancelAll(context: Context) {
            WorkManager.getInstance(context.applicationContext).cancelUniqueWork(WORK_NAME)
        }
    }
}
