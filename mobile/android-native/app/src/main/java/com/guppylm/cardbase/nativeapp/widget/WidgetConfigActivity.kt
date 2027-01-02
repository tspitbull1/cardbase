package com.guppylm.cardbase.nativeapp.widget

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import com.guppylm.cardbase.nativeapp.data.CardRepository
import com.guppylm.cardbase.nativeapp.data.DataMode
import com.guppylm.cardbase.nativeapp.data.FilterConfig
import com.guppylm.cardbase.nativeapp.data.GuppyConstants
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

class WidgetConfigActivity : AppCompatActivity() {

    private var appWidgetId = AppWidgetManager.INVALID_APPWIDGET_ID

    private val elements get() = GuppyConstants.ELEMENTS
    private val supertypes get() = GuppyConstants.SUPERTYPES
    private val intervals get() = GuppyConstants.INTERVALS
    private val dataModes = listOf(
        "🌐 Онлайн" to DataMode.ONLINE,
        "💾 Офлайн SQLite" to DataMode.OFFLINE_SQLITE
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setResult(RESULT_CANCELED)

        appWidgetId = intent?.extras?.getInt(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID
        ) ?: AppWidgetManager.INVALID_APPWIDGET_ID

        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish()
            return
        }

        val repo = CardRepository(this)
        val prefs = repo.prefs
        val existing = prefs.getFilter(appWidgetId)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 48, 40, 48)
        }

        root.addView(TextView(this).apply {
            text = "🧩 Налаштування віджета #$appWidgetId"
            textSize = 20f
            setTextColor(0xFF38BDF8.toInt())
        })

        var spDataMode: Spinner? = null
        if (repo.isLocalSqliteInstalled()) {
            root.addView(TextView(this).apply {
                text = "Режим бази даних:"
                setPadding(0, 20, 0, 6)
            })
            val currentMode = if (repo.shouldUseLocalSqlite()) DataMode.OFFLINE_SQLITE else DataMode.ONLINE
            spDataMode = Spinner(this).apply {
                adapter = ArrayAdapter(
                    this@WidgetConfigActivity,
                    android.R.layout.simple_spinner_dropdown_item,
                    dataModes.map { it.first }
                )
                setSelection(dataModes.indexOfFirst { it.second == currentMode }.coerceAtLeast(0))
            }
            root.addView(spDataMode)
        }

        root.addView(TextView(this).apply {
            text = "Фільтр стихії:"
            setPadding(0, 24, 0, 6)
        })
        val spElement = Spinner(this).apply {
            adapter = ArrayAdapter(this@WidgetConfigActivity, android.R.layout.simple_spinner_dropdown_item, elements.map { it.first })
            setSelection(elements.indexOfFirst { it.second == existing.element }.coerceAtLeast(0))
        }
        root.addView(spElement)

        root.addView(TextView(this).apply {
            text = "Тип картки:"
            setPadding(0, 18, 0, 6)
        })
        val spType = Spinner(this).apply {
            adapter = ArrayAdapter(this@WidgetConfigActivity, android.R.layout.simple_spinner_dropdown_item, supertypes.map { it.first })
            setSelection(supertypes.indexOfFirst { it.second == existing.supertype }.coerceAtLeast(0))
        }
        root.addView(spType)

        root.addView(TextView(this).apply {
            text = "Пошуковий запит (необов'язково, напр. Пікачу або Чарізард):"
            setPadding(0, 18, 0, 6)
        })
        val etSearch = EditText(this).apply {
            hint = "Назва українською / англійською / ID / номер"
            setText(existing.searchQuery)
        }
        root.addView(etSearch)

        root.addView(TextView(this).apply {
            text = "Затримка автоперемикання віджета:"
            setPadding(0, 18, 0, 6)
        })
        val spInterval = Spinner(this).apply {
            adapter = ArrayAdapter(this@WidgetConfigActivity, android.R.layout.simple_spinner_dropdown_item, intervals.map { it.first })
            val idx = intervals.indexOfFirst { it.second == existing.switchIntervalSec }
            setSelection(if (idx >= 0) idx else 0)
        }
        root.addView(spInterval)

        val cbFav = CheckBox(this).apply {
            text = "⭐ Показувати лише «Обрані» картки"
            isChecked = existing.onlyFavorites
        }
        root.addView(cbFav)

        val cbOverlay = CheckBox(this).apply {
            text = "Показувати назву поверх міні-віджета"
            isChecked = existing.showOverlay
        }
        root.addView(cbOverlay)

        val btnSave = Button(this).apply {
            text = "✅ Застосувати до віджета"
            setOnClickListener {
                spDataMode?.let { modeSpinner ->
                    prefs.setDataMode(dataModes[modeSpinner.selectedItemPosition].second)
                }
                val cfg = FilterConfig(
                    element = elements[spElement.selectedItemPosition].second,
                    supertype = supertypes[spType.selectedItemPosition].second,
                    searchQuery = etSearch.text.toString().trim(),
                    onlyFavorites = cbFav.isChecked,
                    switchIntervalSec = intervals[spInterval.selectedItemPosition].second,
                    showOverlay = cbOverlay.isChecked,
                    syncWallpaperWithWidget = existing.syncWallpaperWithWidget
                )
                prefs.saveFilter(cfg, appWidgetId)
                // Запуск ForegroundService/WorkManager прямо з відкритого Activity (дозволено на Android 12+)
                WidgetRotationWorker.schedule(this@WidgetConfigActivity, cfg.switchIntervalSec)

                val manager = AppWidgetManager.getInstance(this@WidgetConfigActivity)
                CoroutineScope(Dispatchers.IO).launch {
                    GuppyCardWidgetProvider.updateSingleWidget(
                        this@WidgetConfigActivity,
                        manager,
                        appWidgetId,
                        advanceToNext = true
                    )
                }

                val result = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                setResult(RESULT_OK, result)
                finish()
            }
        }
        root.addView(btnSave)

        val scroll = ScrollView(this).apply { addView(root) }
        setContentView(scroll)
    }
}
