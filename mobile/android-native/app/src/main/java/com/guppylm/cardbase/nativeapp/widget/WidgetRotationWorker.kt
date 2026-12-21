package com.guppylm.cardbase.nativeapp.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

class WidgetRotationWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val manager = AppWidgetManager.getInstance(applicationContext)
        val ids = manager.getAppWidgetIds(
            ComponentName(applicationContext, GuppyCardWidgetProvider::class.java)
        )
        for (id in ids) {
            GuppyCardWidgetProvider.updateSingleWidget(
                context = applicationContext,
                appWidgetManager = manager,
                appWidgetId = id,
                advanceToNext = true
            )
        }
        return Result.success()
    }

    companion object {
        private const val WORK_NAME = "guppycard_widget_rotation"

        fun schedule(context: Context, intervalSeconds: Int) {
            val wm = WorkManager.getInstance(context.applicationContext)
            if (intervalSeconds <= 0) {
                wm.cancelUniqueWork(WORK_NAME)
                return
            }
            val minutes = (intervalSeconds / 60L).coerceAtLeast(15L)
            val request = PeriodicWorkRequestBuilder<WidgetRotationWorker>(minutes, TimeUnit.MINUTES)
                .build()
            wm.enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.UPDATE,
                request
            )
        }
    }
}
