package com.guppylm.cardbase.nativeapp.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

class ImageCacheManager(context: Context) {
    private val appContext = context.applicationContext
    private val cacheDir = File(appContext.cacheDir, "card_images").apply { mkdirs() }
    private val maxCacheBytes = 150L * 1024L * 1024L // 150 MB disk cap

    fun getCachedFile(cardId: String): File {
        val safe = cardId.replace(Regex("[^A-Za-z0-9_-]"), "_")
        return File(cacheDir, "$safe.img")
    }

    fun cacheStats(): Pair<Int, Long> {
        val files = cacheDir.listFiles() ?: return 0 to 0L
        var bytes = 0L
        var count = 0
        for (f in files) {
            if (f.isFile) {
                count++
                bytes += f.length()
            }
        }
        return count to bytes
    }

    fun clearCache() {
        cacheDir.listFiles()?.forEach { it.delete() }
    }

    fun ensureCached(cardId: String, preferHiRes: Boolean = true): File? {
        val safe = cardId.replace(Regex("[^A-Za-z0-9_-]"), "_")
        val tauriHd = File(appContext.cacheDir, "cards_cache/${safe}_hd.png")
        if (tauriHd.isFile && tauriHd.length() > 512L) {
            return tauriHd
        }
        val file = getCachedFile(cardId)
        if (file.isFile && file.length() > 512L) {
            file.setLastModified(System.currentTimeMillis())
            return file
        }
        val tauriSd = File(appContext.cacheDir, "cards_cache/${safe}.png")
        if (tauriSd.isFile && tauriSd.length() > 512L) {
            return tauriSd
        }
        val candidates = TcgdexUrlResolver.buildCandidateUrls(cardId, preferHiRes)
        for (url in candidates) {
            val ok = downloadBytes(url, file)
            if (ok) {
                trimCacheIfNeeded()
                return file
            }
        }
        return null
    }

    fun loadDownsampledBitmap(cardId: String, reqWidth: Int, reqHeight: Int, preferHiRes: Boolean = true): Bitmap? {
        val file = ensureCached(cardId, preferHiRes) ?: return null
        return decodeDownsampled(file, reqWidth, reqHeight)
    }

    fun decodeDownsampled(file: File, reqWidth: Int, reqHeight: Int): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        val opts = BitmapFactory.Options().apply {
            inSampleSize = calculateInSampleSize(bounds.outWidth, bounds.outHeight, reqWidth, reqHeight)
            inPreferredConfig = Bitmap.Config.ARGB_8888 // Preserve alpha channel for rounded transparent card corners
        }
        return BitmapFactory.decodeFile(file.absolutePath, opts)
    }

    private fun calculateInSampleSize(srcW: Int, srcH: Int, reqW: Int, reqH: Int): Int {
        var inSampleSize = 1
        if (srcH > reqH || srcW > reqW) {
            val halfH = srcH / 2
            val halfW = srcW / 2
            while ((halfH / inSampleSize) >= reqH && (halfW / inSampleSize) >= reqW) {
                inSampleSize *= 2
            }
        }
        return inSampleSize.coerceAtLeast(1)
    }

    private fun downloadBytes(urlStr: String, target: File): Boolean {
        val conn = try {
            (URL(urlStr).openConnection() as HttpURLConnection).apply {
                connectTimeout = 8_000
                readTimeout = 15_000
                setRequestProperty("User-Agent", "GuppyCardNativeAndroid/0.1")
            }
        } catch (_: Exception) {
            return false
        }
        return try {
            if (conn.responseCode !in 200..299) return false
            val bytes = conn.inputStream.use { it.readBytes() }
            if (bytes.size <= 512) return false
            val tmp = File(cacheDir, "${target.name}.tmp")
            FileOutputStream(tmp).use { it.write(bytes) }
            if (target.exists()) target.delete()
            tmp.renameTo(target)
            true
        } catch (_: Exception) {
            false
        } finally {
            conn.disconnect()
        }
    }

    private fun trimCacheIfNeeded() {
        val files = cacheDir.listFiles()?.filter { it.isFile } ?: return
        var total = files.sumOf { it.length() }
        if (total <= maxCacheBytes) return
        for (f in files.sortedBy { it.lastModified() }) {
            total -= f.length()
            f.delete()
            if (total <= maxCacheBytes * 8 / 10) break
        }
    }
}
