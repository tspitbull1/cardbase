package com.guppylm.cardbase.nativeapp.ui

import android.Manifest
import android.app.WallpaperManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.guppylm.cardbase.nativeapp.R
import com.guppylm.cardbase.nativeapp.data.CardRecord
import com.guppylm.cardbase.nativeapp.data.CardRepository
import com.guppylm.cardbase.nativeapp.data.DataMode
import com.guppylm.cardbase.nativeapp.data.FilterConfig
import com.guppylm.cardbase.nativeapp.data.GuppyConstants
import com.guppylm.cardbase.nativeapp.data.ImageCacheManager
import com.guppylm.cardbase.nativeapp.wallpaper.GuppyLiveWallpaperService
import com.guppylm.cardbase.nativeapp.widget.GuppyCardWidgetProvider
import com.guppylm.cardbase.nativeapp.widget.WidgetRotationWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : AppCompatActivity() {

    private val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val autoHandler = Handler(Looper.getMainLooper())
    private lateinit var repo: CardRepository
    private lateinit var imageCache: ImageCacheManager

    private var currentCard: CardRecord? = null
    private var loadGeneration = 0
    private var inAppAutoSec = 0
    private val inAppCycle = listOf(0, 1, 2, 5, 10)
    private val autoRunnable = object : Runnable {
        override fun run() {
            if (inAppAutoSec <= 0) return
            loadCard(specificId = null)
            autoHandler.postDelayed(this, inAppAutoSec * 1000L)
        }
    }

    private lateinit var tvDbStatus: TextView
    private lateinit var progressDb: ProgressBar
    private lateinit var ivCard: ImageView
    private lateinit var tvCardTitle: TextView
    private lateinit var tvCardMeta: TextView
    private lateinit var tvCardBody: TextView
    private lateinit var btnFav: Button
    private lateinit var btnAuto: Button
    private lateinit var spElement: Spinner
    private lateinit var spType: Spinner
    private lateinit var spInterval: Spinner
    private lateinit var etSearch: EditText
    private lateinit var cbOnlyFav: CheckBox
    private lateinit var cbOverlay: CheckBox
    private lateinit var cbSyncWallpaper: CheckBox

    private val elements get() = GuppyConstants.ELEMENTS
    private val supertypes get() = GuppyConstants.SUPERTYPES
    private val intervals get() = GuppyConstants.INTERVALS

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        repo = CardRepository(this)
        imageCache = ImageCacheManager(this)

        buildUi()
        refreshDbStatusLabel()

        val startCardId = intent?.getStringExtra("card_id")
        loadCard(specificId = startCardId)
    }

    override fun onResume() {
        super.onResume()
        if (inAppAutoSec > 0) {
            autoHandler.removeCallbacks(autoRunnable)
            autoHandler.postDelayed(autoRunnable, inAppAutoSec * 1000L)
        }
    }

    override fun onPause() {
        autoHandler.removeCallbacks(autoRunnable)
        super.onPause()
    }

    override fun onDestroy() {
        autoHandler.removeCallbacks(autoRunnable)
        uiScope.cancel()
        super.onDestroy()
    }

    private fun cardBox(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(32, 28, 32, 28)
        background = GradientDrawable().apply {
            setColor(0xFF111827.toInt())
            cornerRadius = 28f
            setStroke(2, 0x4438BDF8)
        }
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { setMargins(0, 0, 0, 24) }
    }

    private fun buildUi() {
        val filter = repo.prefs.getFilter(null)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xFF0B1120.toInt())
            setPadding(32, 48, 32, 64)
        }

        // Header
        root.addView(TextView(this).apply {
            text = "🃏 GuppyCard Native"
            textSize = 24f
            setTextColor(0xFF38BDF8.toInt())
            typeface = android.graphics.Typeface.DEFAULT_BOLD
        })
        root.addView(TextView(this).apply {
            text = "Ультралегкий нативний додаток • Віджети (1×1 → Full, Lock/Home) • Живі шпалери"
            textSize = 12.5f
            setTextColor(0xFF94A3B8.toInt())
            setPadding(0, 4, 0, 20)
        })

        // 1. Live Card Preview
        val previewBox = cardBox()
        ivCard = ImageView(this).apply {
            setImageResource(R.mipmap.ic_launcher)
            scaleType = ImageView.ScaleType.FIT_CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                680
            )
            setOnClickListener { loadCard(specificId = null) }
        }
        previewBox.addView(ivCard)

        tvCardTitle = TextView(this).apply {
            text = "Завантаження картки..."
            textSize = 19f
            setTextColor(Color.WHITE)
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(0, 16, 0, 4)
        }
        previewBox.addView(tvCardTitle)

        tvCardMeta = TextView(this).apply {
            text = ""
            textSize = 13f
            setTextColor(0xFF38BDF8.toInt())
            gravity = Gravity.CENTER_HORIZONTAL
        }
        previewBox.addView(tvCardMeta)

        tvCardBody = TextView(this).apply {
            text = ""
            textSize = 13f
            setTextColor(0xFFCBD5E1.toInt())
            setPadding(0, 12, 0, 14)
        }
        previewBox.addView(tvCardBody)

        val previewActions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        val btnNext = Button(this).apply {
            text = "🎲 Далі"
            setOnClickListener { loadCard(specificId = null) }
        }
        btnAuto = Button(this).apply {
            text = "⏱️ Авто"
            setOnClickListener {
                val nextIdx = (inAppCycle.indexOf(inAppAutoSec) + 1) % inAppCycle.size
                inAppAutoSec = inAppCycle[nextIdx]
                autoHandler.removeCallbacks(autoRunnable)
                if (inAppAutoSec <= 0) {
                    text = "⏱️ Авто"
                    Toast.makeText(this@MainActivity, "Автоперемикання вимкнено", Toast.LENGTH_SHORT).show()
                } else {
                    text = "⏱️ ${inAppAutoSec}с"
                    autoHandler.postDelayed(autoRunnable, inAppAutoSec * 1000L)
                }
            }
        }
        btnFav = Button(this).apply {
            text = "☆ Обране"
            setOnClickListener {
                currentCard?.let { card ->
                    val isFav = repo.prefs.toggleFavorite(card.id)
                    currentCard = card.copy(isFavorite = isFav)
                    text = if (isFav) "★ В обраному" else "☆ Обране"
                    GuppyCardWidgetProvider.refreshAllWidgets(this@MainActivity, advanceToNext = false)
                }
            }
        }
        previewActions.addView(btnNext)
        previewActions.addView(btnAuto)
        previewActions.addView(btnFav)
        previewBox.addView(previewActions)
        root.addView(previewBox)

        // 2. Quick Actions: Widget + Live Wallpaper
        val actionsBox = cardBox()
        actionsBox.addView(TextView(this).apply {
            text = "📱 Віджет (Home / Lock) та Живі шпалери"
            textSize = 16f
            setTextColor(0xFF38BDF8.toInt())
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, 12)
        })
        actionsBox.addView(Button(this).apply {
            text = "🖼️ Встановити анімовані шпалери (Home + Lock)"
            setOnClickListener { openLiveWallpaperPicker() }
        })
        actionsBox.addView(Button(this).apply {
            text = "🧩 Додати віджет на робочий стіл (1×1 → Full)"
            setOnClickListener { pinWidgetToHomeScreen() }
        })
        root.addView(actionsBox)

        // 3. Filters & Switching Delay (shared between Widget & Live Wallpaper)
        val filterBox = cardBox()
        filterBox.addView(TextView(this).apply {
            text = "🎛️ Фільтри та затримка перемикання"
            textSize = 16f
            setTextColor(0xFF38BDF8.toInt())
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, 12)
        })

        filterBox.addView(label("Стихія:"))
        spElement = Spinner(this).apply {
            adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, elements.map { it.first })
            setSelection(elements.indexOfFirst { it.second == filter.element }.coerceAtLeast(0))
        }
        filterBox.addView(spElement)

        filterBox.addView(label("Тип картки:"))
        spType = Spinner(this).apply {
            adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, supertypes.map { it.first })
            setSelection(supertypes.indexOfFirst { it.second == filter.supertype }.coerceAtLeast(0))
        }
        filterBox.addView(spType)

        filterBox.addView(label("Пошук за назвою (укр. / англ. / ID):"))
        etSearch = EditText(this).apply {
            hint = "Наприклад: пікачу, чарізард, base1-4"
            setText(filter.searchQuery)
            setTextColor(Color.WHITE)
            setHintTextColor(0xFF64748B.toInt())
        }
        filterBox.addView(etSearch)

        filterBox.addView(label("Затримка автоперемикання:"))
        spInterval = Spinner(this).apply {
            adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, intervals.map { it.first })
            val idx = intervals.indexOfFirst { it.second == filter.switchIntervalSec }
            setSelection(if (idx >= 0) idx else 8)
        }
        filterBox.addView(spInterval)

        cbOnlyFav = CheckBox(this).apply {
            text = "⭐ Лише обрані картки"
            setTextColor(Color.WHITE)
            isChecked = filter.onlyFavorites
        }
        filterBox.addView(cbOnlyFav)

        cbOverlay = CheckBox(this).apply {
            text = "Показувати український підпис на віджеті та шпалерах"
            setTextColor(Color.WHITE)
            isChecked = filter.showOverlay
        }
        filterBox.addView(cbOverlay)

        cbSyncWallpaper = CheckBox(this).apply {
            text = "🔗 Синхронізувати живі шпалери з фільтром віджета"
            setTextColor(Color.WHITE)
            isChecked = filter.syncWallpaperWithWidget
        }
        filterBox.addView(cbSyncWallpaper)

        filterBox.addView(Button(this).apply {
            text = "💾 Застосувати фільтр до віджета та шпалер"
            setOnClickListener { saveFilterAndApply() }
        })
        root.addView(filterBox)

        // 4. Database Mode: Online vs Local Offline Download
        val dbBox = cardBox()
        dbBox.addView(TextView(this).apply {
            text = "💾 База даних: Онлайн або Локально на телефон"
            textSize = 16f
            setTextColor(0xFF38BDF8.toInt())
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, 8)
        })

        tvDbStatus = TextView(this).apply {
            textSize = 13f
            setTextColor(0xFFCBD5E1.toInt())
            setPadding(0, 0, 0, 10)
        }
        dbBox.addView(tvDbStatus)

        progressDb = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            visibility = android.view.View.GONE
        }
        dbBox.addView(progressDb)

        dbBox.addView(Button(this).apply {
            text = "⬇️ Скачати локальну SQLite БД (7.8 МБ → 68 МБ офлайн)"
            setOnClickListener { downloadLocalDb() }
        })
        dbBox.addView(Button(this).apply {
            text = "🌐 Режим Онлайн (4.65 МБ) / Видалити локальну SQLite"
            setOnClickListener {
                repo.deleteLocalSqliteDatabase()
                refreshDbStatusLabel()
                Toast.makeText(this@MainActivity, "Перемкнуто в Онлайн-режим (звільнено ~68 МБ)", Toast.LENGTH_SHORT).show()
                loadCard(specificId = null)
            }
        })
        dbBox.addView(Button(this).apply {
            text = "📥 Закешувати 25 картинок за фільтром для офлайн-шпалер"
            setOnClickListener { prefetchFilteredImages() }
        })
        dbBox.addView(Button(this).apply {
            text = "🗑️ Очистити кеш зображень"
            setOnClickListener {
                imageCache.clearCache()
                refreshDbStatusLabel()
                Toast.makeText(this@MainActivity, "Кеш зображень очищено", Toast.LENGTH_SHORT).show()
            }
        })
        root.addView(dbBox)

        // 5. Privacy Policy & Unofficial Fan App Disclaimer (Google Play compliance)
        val legalBox = cardBox()
        legalBox.addView(TextView(this).apply {
            text = "🔒 Конфіденційність та про проєкт"
            textSize = 15f
            setTextColor(0xFF38BDF8.toInt())
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, 8)
        })
        legalBox.addView(TextView(this).apply {
            text = "GuppyCard не збирає персональні дані, не містить реклами та трекерів. Неофіційний фан-каталог; Pokémon та Pokémon TCG є торговими марками Nintendo / Creatures / GAME FREAK."
            textSize = 12f
            setTextColor(0xFF94A3B8.toInt())
            setPadding(0, 0, 0, 10)
        })
        legalBox.addView(Button(this).apply {
            text = "📄 Політика конфіденційності (HTTPS)"
            setOnClickListener {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://tspitbull1.github.io/cardbase/privacy.html")))
                } catch (_: Exception) {
                    Toast.makeText(this@MainActivity, "Не вдалося відкрити браузер", Toast.LENGTH_SHORT).show()
                }
            }
        })
        root.addView(legalBox)

        setContentView(ScrollView(this).apply { addView(root) })
    }

    private fun label(txt: String): TextView = TextView(this).apply {
        text = txt
        textSize = 12.5f
        setTextColor(0xFF94A3B8.toInt())
        setPadding(0, 14, 0, 4)
    }

    private fun readUiFilter(): FilterConfig = FilterConfig(
        element = elements[spElement.selectedItemPosition].second,
        supertype = supertypes[spType.selectedItemPosition].second,
        searchQuery = etSearch.text.toString().trim(),
        onlyFavorites = cbOnlyFav.isChecked,
        switchIntervalSec = intervals[spInterval.selectedItemPosition].second,
        showOverlay = cbOverlay.isChecked,
        syncWallpaperWithWidget = cbSyncWallpaper.isChecked
    )

    private fun saveFilterAndApply() {
        val cfg = readUiFilter()
        if (cfg.switchIntervalSec in 1..899 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
            }
        }
        repo.prefs.saveFilter(cfg, null)
        WidgetRotationWorker.schedule(this, cfg.switchIntervalSec)
        GuppyCardWidgetProvider.refreshAllWidgets(this)
        uiScope.launch {
            val count = withContext(Dispatchers.IO) {
                try { repo.countMatching(cfg) } catch (_: Exception) { -1 }
            }
            val msg = if (count >= 0) "Фільтр збережено: знайдено $count карток" else "Фільтр збережено"
            Toast.makeText(this@MainActivity, msg, Toast.LENGTH_SHORT).show()
            loadCard(specificId = null)
        }
    }

    private fun loadCard(specificId: String?) {
        val gen = ++loadGeneration
        val cfg = readUiFilter()
        tvCardTitle.text = "⏳ Завантаження..."
        uiScope.launch {
            val result = withContext(Dispatchers.IO) {
                try {
                    val card = if (!specificId.isNullOrBlank()) {
                        repo.getCardById(specificId) ?: repo.getRandomCard(cfg, currentCard?.id)
                    } else {
                        repo.getRandomCard(cfg, currentCard?.id)
                    }
                    val bmp = card?.let { imageCache.loadDownsampledBitmap(it.id, 600, 840, preferHiRes = true) }
                    card to bmp
                } catch (e: Exception) {
                    null to null
                }
            }
            if (gen != loadGeneration) return@launch
            val (card, bmp) = result
            if (card != null) {
                currentCard = card
                repo.prefs.setLastSharedCardId(card.id)
                tvCardTitle.text = card.displayTitle
                tvCardMeta.text = card.subtitleLine
                tvCardBody.text = card.bodyText
                btnFav.text = if (card.isFavorite) "★ В обраному" else "☆ В обране"
                if (bmp != null) ivCard.setImageBitmap(bmp)
                else ivCard.setImageResource(R.mipmap.ic_launcher)
            } else {
                currentCard = null
                btnFav.text = "☆ Обране"
                ivCard.setImageResource(R.mipmap.ic_launcher)
                tvCardTitle.text = "Карток за фільтром не знайдено"
                tvCardMeta.text = "Перевірте фільтр або підключення до інтернету"
                tvCardBody.text = ""
            }
            refreshDbStatusLabel()
        }
    }

    private fun downloadLocalDb() {
        progressDb.visibility = android.view.View.VISIBLE
        progressDb.progress = 5
        tvDbStatus.text = "⏳ Завантаження guppylm_cards.db.gz (7.84 МБ)..."
        uiScope.launch {
            try {
                val bytes = withContext(Dispatchers.IO) {
                    repo.downloadLocalSqliteDatabase { pct ->
                        runOnUiThread { progressDb.progress = pct }
                    }
                }
                Toast.makeText(
                    this@MainActivity,
                    "✅ Локальну SQLite БД встановлено (${bytes / (1024 * 1024)} МБ)",
                    Toast.LENGTH_LONG
                ).show()
                loadCard(specificId = null)
            } catch (e: Exception) {
                Toast.makeText(this@MainActivity, "❌ Помилка: ${e.message}", Toast.LENGTH_LONG).show()
            } finally {
                progressDb.visibility = android.view.View.GONE
                refreshDbStatusLabel()
            }
        }
    }

    private fun prefetchFilteredImages() {
        val cfg = readUiFilter()
        progressDb.visibility = android.view.View.VISIBLE
        progressDb.progress = 0
        tvDbStatus.text = "⏳ Кешування 25 карток за фільтром..."
        uiScope.launch {
            val cached = withContext(Dispatchers.IO) {
                val list = try { repo.sampleCardsForFilter(cfg, 25) } catch (_: Exception) { emptyList() }
                var ok = 0
                list.forEachIndexed { idx, card ->
                    if (imageCache.ensureCached(card.id, preferHiRes = true) != null) ok++
                    val pct = ((idx + 1) * 100) / list.size.coerceAtLeast(1)
                    runOnUiThread { progressDb.progress = pct }
                }
                ok
            }
            progressDb.visibility = android.view.View.GONE
            refreshDbStatusLabel()
            Toast.makeText(this@MainActivity, "✅ Закешовано $cached карток для офлайн-шпалер", Toast.LENGTH_SHORT).show()
        }
    }

    private fun refreshDbStatusLabel() {
        val mode = repo.prefs.getDataMode()
        val sqliteMb = repo.localSqliteSizeBytes() / (1024.0 * 1024.0)
        val (imgCount, imgBytes) = imageCache.cacheStats()
        val imgMb = imgBytes / (1024.0 * 1024.0)
        val modeText = if (mode == DataMode.OFFLINE_SQLITE && repo.isLocalSqliteInstalled()) {
            "💾 Локальна SQLite (${"%.1f".format(sqliteMb)} МБ, 100% офлайн)"
        } else {
            "🌐 Онлайн-режим (компактний архів 4.65 МБ)"
        }
        tvDbStatus.text = "Режим: $modeText\nКеш зображень: $imgCount шт. (${"%.1f".format(imgMb)} МБ)"
    }

    private fun openLiveWallpaperPicker() {
        try {
            val intent = Intent(WallpaperManager.ACTION_CHANGE_LIVE_WALLPAPER).apply {
                putExtra(
                    WallpaperManager.EXTRA_LIVE_WALLPAPER_COMPONENT,
                    ComponentName(this@MainActivity, GuppyLiveWallpaperService::class.java)
                )
            }
            startActivity(intent)
        } catch (_: Exception) {
            try {
                startActivity(Intent(WallpaperManager.ACTION_LIVE_WALLPAPER_CHOOSER))
            } catch (_: Exception) {
                Toast.makeText(this, "Відкрийте «Шпалери → Живі шпалери → GuppyCard» у налаштуваннях Android", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun pinWidgetToHomeScreen() {
        val manager = AppWidgetManager.getInstance(this)
        val provider = ComponentName(this, GuppyCardWidgetProvider::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.isRequestPinAppWidgetSupported) {
            manager.requestPinAppWidget(provider, null, null)
        } else {
            Toast.makeText(
                this,
                "Затисніть вільне місце на робочому столі → Віджети → GuppyCard (можна розтягнути від 1×1 до повного екрана)",
                Toast.LENGTH_LONG
            ).show()
        }
    }
}
