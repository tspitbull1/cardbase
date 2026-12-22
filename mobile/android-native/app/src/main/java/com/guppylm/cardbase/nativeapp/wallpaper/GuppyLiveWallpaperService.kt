package com.guppylm.cardbase.nativeapp.wallpaper

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.os.Handler
import android.os.Looper
import android.service.wallpaper.WallpaperService
import android.view.SurfaceHolder
import com.guppylm.cardbase.nativeapp.data.CardRecord
import com.guppylm.cardbase.nativeapp.data.CardRepository
import com.guppylm.cardbase.nativeapp.data.ImageCacheManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlin.math.cos
import kotlin.math.min

/**
 * Енергоефективні анімовані живі шпалери (працюють на робочому столі ТА екрані блокування).
 * Читають ті самі налаштування фільтрів і затримки, що й віджет GuppyCard.
 * Повністю зупиняють рендер при onVisibilityChanged(false) -> 0% CPU при вимкненому екрані.
 */
class GuppyLiveWallpaperService : WallpaperService() {

    override fun onCreateEngine(): Engine = GuppyWallpaperEngine()

    inner class GuppyWallpaperEngine : Engine() {
        private val repo = CardRepository(applicationContext)
        private val imageCache = ImageCacheManager(applicationContext)
        private val engineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        private val mainHandler = Handler(Looper.getMainLooper())

        @Volatile
        private var visible = false
        private var surfaceW = 1080
        private var surfaceH = 1920
        private var xOffset = 0.5f

        @Volatile
        private var currentCard: CardRecord? = null
        @Volatile
        private var currentBitmap: Bitmap? = null
        @Volatile
        private var prevBitmap: Bitmap? = null
        @Volatile
        private var prefetchedCard: CardRecord? = null
        @Volatile
        private var prefetchedBitmap: Bitmap? = null
        @Volatile
        private var isPrefetching = false

        private var transitionProgress = 1f
        private var lastSwitchTimeMs = 0L
        private var animTickMs = 0L
        private var isLoadingNext = false

        private val cardPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val sheenPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val textTitlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 44f
            isFakeBoldText = true
            textAlign = Paint.Align.CENTER
            setShadowLayer(8f, 0f, 3f, Color.BLACK)
        }
        private val textSubPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0xFF38BDF8.toInt()
            textSize = 30f
            textAlign = Paint.Align.CENTER
            setShadowLayer(6f, 0f, 2f, Color.BLACK)
        }
        private val cardMatrix = Matrix()

        private val frameRunnable = object : Runnable {
            override fun run() {
                if (!visible) return
                val now = System.currentTimeMillis()
                val filter = repo.prefs.getFilter(null)
                val intervalMs = if (filter.switchIntervalSec > 0) filter.switchIntervalSec * 1000L else Long.MAX_VALUE

                if ((currentBitmap == null || (now - lastSwitchTimeMs) >= intervalMs) && !isLoadingNext) {
                    val readyCard = prefetchedCard
                    val readyBmp = prefetchedBitmap
                    if (currentBitmap != null && readyCard != null && readyBmp != null && !readyBmp.isRecycled) {
                        prevBitmap = currentBitmap
                        currentBitmap = readyBmp
                        currentCard = readyCard
                        prefetchedCard = null
                        prefetchedBitmap = null
                        repo.prefs.setLastSharedCardId(readyCard.id)
                        transitionProgress = 0f
                        lastSwitchTimeMs = now
                        prefetchNextCardAsync()
                    } else {
                        loadNextCardAsync()
                    }
                } else if (prefetchedBitmap == null && !isPrefetching && !isLoadingNext && currentBitmap != null) {
                    prefetchNextCardAsync()
                }

                if (transitionProgress < 1f) {
                    val step = if (filter.switchIntervalSec in 1..3) 0.095f else 0.055f
                    transitionProgress = (transitionProgress + step).coerceAtMost(1f)
                }
                animTickMs = now
                drawFrame()

                // 30 FPS під час анімації переходу, 4 FPS у спокої для економії батареї
                val delayMs = if (transitionProgress < 1f) 33L else 250L
                mainHandler.postDelayed(this, delayMs)
            }
        }

        override fun onSurfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
            super.onSurfaceChanged(holder, format, width, height)
            surfaceW = width.coerceAtLeast(320)
            surfaceH = height.coerceAtLeast(480)
            if (visible) drawFrame()
        }

        override fun onVisibilityChanged(visible: Boolean) {
            this.visible = visible
            mainHandler.removeCallbacks(frameRunnable)
            if (visible) {
                val filter = repo.prefs.getFilter(null)
                // Якщо обрано режим "при розблокуванні" (interval == 0) або картка ще не завантажена
                if (currentBitmap == null || (filter.switchIntervalSec == 0 && System.currentTimeMillis() - lastSwitchTimeMs > 3000L)) {
                    loadNextCardAsync()
                }
                mainHandler.post(frameRunnable)
            }
        }

        override fun onOffsetsChanged(
            xOffset: Float,
            yOffset: Float,
            xOffsetStep: Float,
            yOffsetStep: Float,
            xPixelOffset: Int,
            yPixelOffset: Int
        ) {
            this.xOffset = xOffset
            if (visible) drawFrame()
        }

        override fun onDestroy() {
            visible = false
            mainHandler.removeCallbacks(frameRunnable)
            engineScope.cancel()
            currentBitmap = null
            prevBitmap = null
            prefetchedBitmap = null
            prefetchedCard = null
            super.onDestroy()
        }

        private fun prefetchNextCardAsync() {
            if (isPrefetching) return
            isPrefetching = true
            engineScope.launch {
                try {
                    val filter = repo.prefs.getFilter(null)
                    val nextCard = repo.getRandomCard(filter, currentCard?.id) ?: return@launch
                    val reqW = (surfaceW * 0.78f).toInt().coerceIn(360, 740)
                    val reqH = (reqW * 1.4f).toInt()
                    val bmp = imageCache.loadDownsampledBitmap(nextCard.id, reqW, reqH, preferHiRes = true)
                    if (bmp != null) {
                        prefetchedCard = nextCard
                        prefetchedBitmap = bmp
                    }
                } catch (_: Exception) {
                } finally {
                    isPrefetching = false
                }
            }
        }

        private fun loadNextCardAsync() {
            isLoadingNext = true
            engineScope.launch {
                try {
                    val filter = repo.prefs.getFilter(null)
                    val excludeId = currentCard?.id
                    val nextCard = if (filter.syncWallpaperWithWidget && currentCard == null) {
                        repo.prefs.getLastSharedCardId()?.let { repo.getCardById(it) }
                            ?: repo.getRandomCard(filter, excludeId)
                    } else {
                        repo.getRandomCard(filter, excludeId)
                    }

                    if (nextCard != null) {
                        val reqW = (surfaceW * 0.78f).toInt().coerceIn(360, 740)
                        val reqH = (reqW * 1.4f).toInt()
                        val bmp = imageCache.loadDownsampledBitmap(nextCard.id, reqW, reqH, preferHiRes = true)
                        if (bmp != null) {
                            prevBitmap = currentBitmap
                            currentBitmap = bmp
                            currentCard = nextCard
                            repo.prefs.setLastSharedCardId(nextCard.id)
                            transitionProgress = 0f
                            lastSwitchTimeMs = System.currentTimeMillis()
                            prefetchNextCardAsync()
                        }
                    }
                } catch (_: Exception) {
                    // У разі офлайну залишаємо поточну картку
                } finally {
                    isLoadingNext = false
                }
            }
        }

        private fun elementAccentColor(element: String): Int = when (element) {
            "Вогонь" -> 0xFFEF4444.toInt()
            "Вода" -> 0xFF38BDF8.toInt()
            "Трава" -> 0xFF22C55E.toInt()
            "Електрика", "Блискавка" -> 0xFFFACC15.toInt()
            "Психіка", "Психо" -> 0xFFC084FC.toInt()
            "Бій", "Боротьба" -> 0xFFF97316.toInt()
            "Темрява" -> 0xFF6366F1.toInt()
            "Метал" -> 0xFF94A3B8.toInt()
            "Дракон" -> 0xFFF59E0B.toInt()
            "Фея" -> 0xFFF472B6.toInt()
            else -> 0xFF38BDF8.toInt()
        }

        private fun drawFrame() {
            val holder = surfaceHolder
            var canvas: Canvas? = null
            try {
                canvas = holder.lockHardwareCanvas()
                if (canvas == null) return

                val w = surfaceW.toFloat()
                val h = surfaceH.toFloat()
                val card = currentCard
                val accent = elementAccentColor(card?.element ?: "")

                // 1. Темний космічний фон із аурою стихії
                val bgGrad = RadialGradient(
                    w * (0.4f + xOffset * 0.2f),
                    h * 0.42f,
                    min(w, h) * 0.85f,
                    intArrayOf(
                        Color.argb(90, Color.red(accent), Color.green(accent), Color.blue(accent)),
                        0xFF0F172A.toInt(),
                        0xFF020617.toInt()
                    ),
                    floatArrayOf(0f, 0.55f, 1f),
                    Shader.TileMode.CLAMP
                )
                bgPaint.shader = bgGrad
                canvas.drawRect(0f, 0f, w, h, bgPaint)

                // 2. Картка по центру з плавним 3D-переворотом/кросфейдом і паралаксом
                val targetCardW = min(w * 0.78f, h * 0.48f)
                val targetCardH = targetCardW * 1.394f
                val parallaxX = (xOffset - 0.5f) * w * 0.08f
                val cx = w / 2f + parallaxX
                val cy = h * 0.46f

                val t = transitionProgress
                val flipScaleX = if (t < 0.5f) {
                    cos(t * Math.PI).toFloat().coerceAtLeast(0.05f)
                } else {
                    (-cos(t * Math.PI)).toFloat().coerceAtLeast(0.05f)
                }
                val bmpToDraw = if (t < 0.5f && prevBitmap != null) prevBitmap else currentBitmap

                if (bmpToDraw != null && !bmpToDraw.isRecycled) {
                    val drawW = targetCardW * flipScaleX
                    val left = cx - drawW / 2f
                    val top = cy - targetCardH / 2f
                    val dst = RectF(left, top, left + drawW, top + targetCardH)

                    cardPaint.alpha = 255
                    canvas.drawBitmap(bmpToDraw, null, dst, cardPaint)

                    // Легкий голографічний відблиск по діагоналі
                    val phase = ((animTickMs % 6000L) / 6000f) * 2f - 0.5f
                    val sheenX = left + drawW * phase
                    sheenPaint.shader = LinearGradient(
                        sheenX - drawW * 0.35f,
                        top,
                        sheenX + drawW * 0.35f,
                        top + targetCardH,
                        intArrayOf(0x00FFFFFF, 0x26FFFFFF, 0x00FFFFFF),
                        floatArrayOf(0f, 0.5f, 1f),
                        Shader.TileMode.CLAMP
                    )
                    canvas.drawRect(dst, sheenPaint)
                }

                // 3. Компактний український підпис під карткою (якщо увімкнено у налаштуваннях)
                val filter = repo.prefs.getFilter(null)
                if (filter.showOverlay && card != null) {
                    val textY = cy + targetCardH / 2f + 68f
                    canvas.drawText(card.displayTitle, w / 2f, textY, textTitlePaint)
                    if (card.subtitleLine.isNotBlank()) {
                        canvas.drawText(card.subtitleLine, w / 2f, textY + 42f, textSubPaint)
                    }
                }
            } catch (_: Exception) {
                // Ігноруємо гонку при закритті поверхні
            } finally {
                if (canvas != null) {
                    try {
                        holder.unlockCanvasAndPost(canvas)
                    } catch (_: Exception) {}
                }
            }
        }
    }
}
