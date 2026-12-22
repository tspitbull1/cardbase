package com.guppylm.cardbase.nativeapp.data

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.util.JsonReader
import android.util.JsonToken
import org.json.JSONArray
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.GZIPInputStream
import kotlin.random.Random

class CardRepository(private val context: Context) {
    private val appContext = context.applicationContext
    val prefs = PrefsStore(appContext)

    private val localDbFile: File
        get() = File(appContext.filesDir, "guppylm_cards.db")

    private val onlineCacheGzFile: File
        get() = File(appContext.cacheDir, "cards_web_v2.json.gz")

    companion object {
        const val ONLINE_CATALOG_URL =
            "https://tspitbull1.github.io/cardbase/cards_web.json.gz?v=2026-12-21-v2"
        const val OFFLINE_SQLITE_GZ_URL =
            "https://raw.githubusercontent.com/tspitbull1/cardbase/main/src-tauri/resources/guppylm_cards.db.gz"

        @Volatile
        private var cachedOnlineCards: List<CardRecord>? = null

        @Volatile
        private var cachedDb: SQLiteDatabase? = null

        private val dbLock = Any()

        fun buildWhereClause(filter: FilterConfig, favorites: Set<String>): Pair<String, Array<String>> {
            val clauses = mutableListOf<String>()
            val args = mutableListOf<String>()

            if (filter.element.isNotBlank()) {
                clauses.add("primary_element = ?")
                args.add(filter.element)
            }
            if (filter.supertype.isNotBlank()) {
                clauses.add("supertype = ?")
                args.add(filter.supertype)
            }
            if (filter.rarity.isNotBlank()) {
                clauses.add("rarity_name = ?")
                args.add(filter.rarity)
            }
            if (filter.onlyFavorites) {
                if (favorites.isEmpty()) {
                    clauses.add("1 = 0")
                } else {
                    val placeholders = favorites.joinToString(",") { "?" }
                    clauses.add("id IN ($placeholders)")
                    args.addAll(favorites)
                }
            }
            val where = if (clauses.isEmpty()) "1=1" else clauses.joinToString(" AND ")
            return where to args.toTypedArray()
        }
    }

    fun isLocalSqliteInstalled(): Boolean {
        return localDbFile.isFile && localDbFile.length() > 100_000L
    }

    fun localSqliteSizeBytes(): Long = if (isLocalSqliteInstalled()) localDbFile.length() else 0L

    fun onlineCacheSizeBytes(): Long = if (onlineCacheGzFile.isFile) onlineCacheGzFile.length() else 0L

    fun downloadLocalSqliteDatabase(onProgress: (Int) -> Unit = {}): Long {
        val tmpGz = File(appContext.cacheDir, "guppylm_cards.db.gz.tmp")
        val tmpDb = File(appContext.filesDir, "guppylm_cards.db.tmp")
        downloadUrlToFile(OFFLINE_SQLITE_GZ_URL, tmpGz) { pct -> onProgress((pct * 0.7).toInt()) }

        GZIPInputStream(BufferedInputStream(FileInputStream(tmpGz), 65536)).use { gzis ->
            FileOutputStream(tmpDb).use { out ->
                val buf = ByteArray(65536)
                var read: Int
                while (gzis.read(buf).also { read = it } != -1) {
                    out.write(buf, 0, read)
                }
            }
        }
        tmpGz.delete()

        synchronized(dbLock) {
            cachedDb?.close()
            cachedDb = null
            if (localDbFile.exists()) localDbFile.delete()
            tmpDb.renameTo(localDbFile)
        }
        prefs.setDataMode(DataMode.OFFLINE_SQLITE)
        onProgress(100)
        return localDbFile.length()
    }

    fun deleteLocalSqliteDatabase() {
        synchronized(dbLock) {
            cachedDb?.close()
            cachedDb = null
            localDbFile.delete()
            File(appContext.filesDir, "guppylm_cards.db-wal").delete()
            File(appContext.filesDir, "guppylm_cards.db-shm").delete()
        }
        prefs.setDataMode(DataMode.ONLINE)
    }

    fun getRandomCard(filter: FilterConfig, excludeId: String? = null): CardRecord? {
        return if (prefs.getDataMode() == DataMode.OFFLINE_SQLITE && isLocalSqliteInstalled()) {
            querySqliteRandom(filter, excludeId)
        } else {
            val pool = filterOnlinePool(loadOnlineCards(), filter)
            if (pool.isEmpty()) return null
            val candidates = if (excludeId != null && pool.size > 1) {
                pool.filter { it.id != excludeId }
            } else {
                pool
            }
            val picked = candidates[Random.nextInt(candidates.size)]
            picked.copy(isFavorite = prefs.isFavorite(picked.id))
        }
    }

    fun getCardById(cardId: String): CardRecord? {
        if (prefs.getDataMode() == DataMode.OFFLINE_SQLITE && isLocalSqliteInstalled()) {
            val db = openSqlite() ?: return null
            db.rawQuery(
                """
                SELECT id, COALESCE(name_en,''), COALESCE(name_uk,''), COALESCE(supertype,''),
                       COALESCE(primary_element,''), COALESCE(hp,''), COALESCE(set_name_ua, set_name_en, ''),
                       COALESCE(card_number,''), COALESCE(rarity_name,''), COALESCE(season_era,''),
                       COALESCE(price_estimate_2026_uah, 0), COALESCE(price_estimate_2026_usd, 0),
                       COALESCE(rules_summary,''), COALESCE(attacks_json,'')
                FROM cards WHERE id = ? LIMIT 1
                """.trimIndent(),
                arrayOf(cardId)
            ).use { c ->
                if (c.moveToFirst()) return cursorToCard(c)
            }
            return null
        }
        val found = loadOnlineCards().firstOrNull { it.id == cardId } ?: return null
        return found.copy(isFavorite = prefs.isFavorite(found.id))
    }

    fun sampleCardsForFilter(filter: FilterConfig, limit: Int = 24): List<CardRecord> {
        return if (prefs.getDataMode() == DataMode.OFFLINE_SQLITE && isLocalSqliteInstalled()) {
            val db = openSqlite() ?: return emptyList()
            val (where, args) = buildWhereClause(filter, prefs.getFavorites())
            val out = mutableListOf<CardRecord>()
            db.rawQuery(
                """
                SELECT id, COALESCE(name_en,''), COALESCE(name_uk,''), COALESCE(supertype,''),
                       COALESCE(primary_element,''), COALESCE(hp,''), COALESCE(set_name_ua, set_name_en, ''),
                       COALESCE(card_number,''), COALESCE(rarity_name,''), COALESCE(season_era,''),
                       COALESCE(price_estimate_2026_uah, 0), COALESCE(price_estimate_2026_usd, 0),
                       COALESCE(rules_summary,''), COALESCE(attacks_json,'')
                FROM cards WHERE $where ORDER BY RANDOM() LIMIT $limit
                """.trimIndent(),
                args
            ).use { c ->
                while (c.moveToNext()) out.add(cursorToCard(c))
            }
            out
        } else {
            filterOnlinePool(loadOnlineCards(), filter).shuffled().take(limit)
        }
    }

    fun countMatching(filter: FilterConfig): Int {
        return if (prefs.getDataMode() == DataMode.OFFLINE_SQLITE && isLocalSqliteInstalled()) {
            val db = openSqlite() ?: return 0
            val q = filter.searchQuery.trim().lowercase()
            if (q.isNotEmpty()) {
                return querySqliteMatchingSearch(db, filter, q, 25000).size
            }
            val (where, args) = buildWhereClause(filter, prefs.getFavorites())
            db.rawQuery("SELECT COUNT(*) FROM cards WHERE $where", args).use { c ->
                if (c.moveToFirst()) c.getInt(0) else 0
            }
        } else {
            filterOnlinePool(loadOnlineCards(), filter).size
        }
    }

    private fun openSqlite(): SQLiteDatabase? {
        synchronized(dbLock) {
            cachedDb?.let { if (it.isOpen) return it }
            if (!isLocalSqliteInstalled()) return null
            val db = SQLiteDatabase.openDatabase(
                localDbFile.absolutePath,
                null,
                SQLiteDatabase.OPEN_READONLY
            )
            cachedDb = db
            return db
        }
    }

    private fun querySqliteRandom(filter: FilterConfig, excludeId: String?): CardRecord? {
        val db = openSqlite() ?: return null
        val q = filter.searchQuery.trim().lowercase()
        if (q.isNotEmpty()) {
            val matches = querySqliteMatchingSearch(db, filter, q, 200)
            if (matches.isEmpty()) return null
            val pool = if (excludeId != null && matches.size > 1) matches.filter { it.id != excludeId } else matches
            return pool[Random.nextInt(pool.size)]
        }

        val (where, baseArgs) = buildWhereClause(filter, prefs.getFavorites())
        val finalWhere = if (excludeId != null) "($where) AND id != ?" else where
        val finalArgs = if (excludeId != null) baseArgs + excludeId else baseArgs

        val sql = """
            SELECT id, COALESCE(name_en,''), COALESCE(name_uk,''), COALESCE(supertype,''),
                   COALESCE(primary_element,''), COALESCE(hp,''), COALESCE(set_name_ua, set_name_en, ''),
                   COALESCE(card_number,''), COALESCE(rarity_name,''), COALESCE(season_era,''),
                   COALESCE(price_estimate_2026_uah, 0), COALESCE(price_estimate_2026_usd, 0),
                   COALESCE(rules_summary,''), COALESCE(attacks_json,'')
            FROM cards WHERE $finalWhere ORDER BY RANDOM() LIMIT 1
        """.trimIndent()

        db.rawQuery(sql, finalArgs).use { c ->
            if (c.moveToFirst()) return cursorToCard(c)
        }
        if (excludeId != null) {
            return querySqliteRandom(filter, null)
        }
        return null
    }

    private fun querySqliteMatchingSearch(
        db: SQLiteDatabase,
        filter: FilterConfig,
        qLower: String,
        maxResults: Int
    ): List<CardRecord> {
        val (where, args) = buildWhereClause(filter, prefs.getFavorites())
        val out = mutableListOf<CardRecord>()
        db.rawQuery(
            """
            SELECT id, COALESCE(name_en,''), COALESCE(name_uk,''), COALESCE(supertype,''),
                   COALESCE(primary_element,''), COALESCE(hp,''), COALESCE(set_name_ua, set_name_en, ''),
                   COALESCE(card_number,''), COALESCE(rarity_name,''), COALESCE(season_era,''),
                   COALESCE(price_estimate_2026_uah, 0), COALESCE(price_estimate_2026_usd, 0),
                   COALESCE(rules_summary,''), COALESCE(attacks_json,'')
            FROM cards WHERE $where
            """.trimIndent(),
            args
        ).use { c ->
            while (c.moveToNext()) {
                val id = c.getString(0) ?: ""
                val en = c.getString(1) ?: ""
                val uk = c.getString(2) ?: ""
                if (id.lowercase().contains(qLower) ||
                    en.lowercase().contains(qLower) ||
                    uk.lowercase().contains(qLower)
                ) {
                    out.add(cursorToCard(c))
                    if (out.size >= maxResults) break
                }
            }
        }
        return out
    }

    private fun cursorToCard(c: android.database.Cursor): CardRecord {
        val id = c.getString(0) ?: ""
        return CardRecord(
            id = id,
            nameEn = c.getString(1) ?: "",
            nameUk = c.getString(2) ?: "",
            supertype = c.getString(3) ?: "",
            element = c.getString(4) ?: "",
            hp = c.getString(5) ?: "",
            setNameUa = c.getString(6) ?: "",
            cardNumber = c.getString(7) ?: "",
            rarity = c.getString(8) ?: "",
            seasonEra = c.getString(9) ?: "",
            priceUah = c.getDouble(10),
            priceUsd = c.getDouble(11),
            rulesSummary = c.getString(12) ?: "",
            attacksText = formatAttacks(c.getString(13) ?: ""),
            isFavorite = prefs.isFavorite(id)
        )
    }

    @Synchronized
    fun loadOnlineCards(forceRefresh: Boolean = false): List<CardRecord> {
        if (!forceRefresh) {
            cachedOnlineCards?.let { if (it.isNotEmpty()) return it }
        }
        val needDownload = forceRefresh || !onlineCacheGzFile.isFile || onlineCacheGzFile.length() < 100_000L
        if (needDownload) {
            downloadUrlToFile(ONLINE_CATALOG_URL, onlineCacheGzFile)
        }
        val list = try {
            parseOnlineCatalogStream(onlineCacheGzFile)
        } catch (e: IOException) {
            if (!forceRefresh) {
                onlineCacheGzFile.delete()
                downloadUrlToFile(ONLINE_CATALOG_URL, onlineCacheGzFile)
                parseOnlineCatalogStream(onlineCacheGzFile)
            } else {
                throw e
            }
        }
        cachedOnlineCards = list
        return list
    }

    private fun parseOnlineCatalogStream(file: File): List<CardRecord> {
        val list = ArrayList<CardRecord>(21_000)
        val internPool = HashMap<String, String>(512)
        fun intern(s: String): String = if (s.isEmpty()) "" else internPool.getOrPut(s) { s }

        JsonReader(
            InputStreamReader(
                GZIPInputStream(BufferedInputStream(FileInputStream(file), 32_768)),
                Charsets.UTF_8
            )
        ).use { reader ->
            reader.isLenient = true
            reader.beginArray()
            while (reader.hasNext()) {
                if (reader.peek() != JsonToken.BEGIN_OBJECT) {
                    reader.skipValue()
                    continue
                }
                var id = ""
                var nameEn = ""
                var nameUk = ""
                var supertype = ""
                var element = ""
                var hp = ""
                var setNameUa = ""
                var setNameEn = ""
                var cardNumber = ""
                var rarity = ""
                var seasonEra = ""
                var priceUah = 0.0
                var priceUsd = 0.0
                var rulesSummary = ""
                var attacksRaw = ""

                reader.beginObject()
                while (reader.hasNext()) {
                    when (reader.nextName()) {
                        "id" -> id = readStringOrEmpty(reader)
                        "name_en" -> nameEn = readStringOrEmpty(reader)
                        "name_uk" -> nameUk = readStringOrEmpty(reader)
                        "supertype" -> supertype = intern(readStringOrEmpty(reader))
                        "primary_element" -> element = intern(readStringOrEmpty(reader))
                        "hp" -> hp = readStringOrEmpty(reader)
                        "set_name_ua" -> setNameUa = readStringOrEmpty(reader)
                        "set_name_en" -> setNameEn = readStringOrEmpty(reader)
                        "card_number" -> cardNumber = readStringOrEmpty(reader)
                        "rarity_name" -> rarity = intern(readStringOrEmpty(reader))
                        "season_era" -> seasonEra = intern(readStringOrEmpty(reader))
                        "price_estimate_2026_uah" -> priceUah = readDoubleOrZero(reader)
                        "price_estimate_2026_usd" -> priceUsd = readDoubleOrZero(reader)
                        "rules_summary" -> rulesSummary = readStringOrEmpty(reader)
                        "attacks_json" -> attacksRaw = readStringOrEmpty(reader)
                        else -> reader.skipValue()
                    }
                }
                reader.endObject()

                if (id.isNotBlank()) {
                    val resolvedSet = intern(if (setNameUa.isNotBlank()) setNameUa else setNameEn)
                    list.add(
                        CardRecord(
                            id = id,
                            nameEn = nameEn,
                            nameUk = nameUk,
                            supertype = supertype,
                            element = element,
                            hp = hp,
                            setNameUa = resolvedSet,
                            cardNumber = cardNumber,
                            rarity = rarity,
                            seasonEra = seasonEra,
                            priceUah = priceUah,
                            priceUsd = priceUsd,
                            rulesSummary = rulesSummary,
                            attacksText = formatAttacks(attacksRaw)
                        )
                    )
                }
            }
            reader.endArray()
        }
        return list
    }

    private fun readStringOrEmpty(reader: JsonReader): String {
        return when (reader.peek()) {
            JsonToken.NULL -> {
                reader.nextNull()
                ""
            }
            JsonToken.STRING, JsonToken.NUMBER -> reader.nextString() ?: ""
            JsonToken.BOOLEAN -> reader.nextBoolean().toString()
            else -> {
                reader.skipValue()
                ""
            }
        }
    }

    private fun readDoubleOrZero(reader: JsonReader): Double {
        return when (reader.peek()) {
            JsonToken.NULL -> {
                reader.nextNull()
                0.0
            }
            JsonToken.NUMBER -> reader.nextDouble()
            JsonToken.STRING -> reader.nextString()?.toDoubleOrNull() ?: 0.0
            else -> {
                reader.skipValue()
                0.0
            }
        }
    }

    private fun filterOnlinePool(all: List<CardRecord>, filter: FilterConfig): List<CardRecord> {
        val favs = if (filter.onlyFavorites) prefs.getFavorites() else emptySet()
        val q = filter.searchQuery.trim().lowercase()
        return all.filter { card ->
            if (filter.onlyFavorites && !favs.contains(card.id)) return@filter false
            if (filter.element.isNotBlank() && card.element != filter.element) return@filter false
            if (filter.supertype.isNotBlank() && card.supertype != filter.supertype) return@filter false
            if (filter.rarity.isNotBlank() && card.rarity != filter.rarity) return@filter false
            if (q.isNotEmpty()) {
                val hit = card.id.lowercase().contains(q) ||
                    card.nameUk.lowercase().contains(q) ||
                    card.nameEn.lowercase().contains(q)
                if (!hit) return@filter false
            }
            true
        }
    }

    private fun formatAttacks(rawJson: String): String {
        if (rawJson.isBlank() || rawJson == "[]") return ""
        return try {
            val arr = JSONArray(rawJson)
            buildList {
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    val name = o.optString("name_uk", o.optString("name", "")).trim()
                    val dmg = o.optString("damage", "").trim()
                    val text = o.optString("text_uk", o.optString("text", "")).trim()
                    if (name.isNotEmpty()) {
                        val header = if (dmg.isNotEmpty()) "⚔️ $name ($dmg)" else "⚔️ $name"
                        add(if (text.isNotEmpty()) "$header: $text" else header)
                    }
                }
            }.joinToString("\n")
        } catch (_: Exception) {
            ""
        }
    }

    private fun downloadUrlToFile(urlStr: String, target: File, onProgress: (Int) -> Unit = {}) {
        val tmp = File(target.parentFile, "${target.name}.dl")
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 60_000
            setRequestProperty("User-Agent", "GuppyCardNativeAndroid/0.1")
        }
        try {
            if (conn.responseCode !in 200..299) {
                throw IllegalStateException("HTTP ${conn.responseCode} при завантаженні $urlStr")
            }
            val total = conn.contentLengthLong
            var downloaded = 0L
            BufferedInputStream(conn.inputStream, 65536).use { input ->
                FileOutputStream(tmp).use { output ->
                    val buf = ByteArray(65536)
                    var n: Int
                    while (input.read(buf).also { n = it } != -1) {
                        output.write(buf, 0, n)
                        downloaded += n
                        if (total > 0) {
                            onProgress(((downloaded * 100) / total).toInt().coerceIn(0, 100))
                        }
                    }
                }
            }
            if (target.exists()) target.delete()
            tmp.renameTo(target)
        } finally {
            conn.disconnect()
            if (tmp.exists()) tmp.delete()
        }
    }
}
