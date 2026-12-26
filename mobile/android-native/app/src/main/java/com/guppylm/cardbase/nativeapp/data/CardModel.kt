package com.guppylm.cardbase.nativeapp.data

import android.appwidget.AppWidgetManager
import android.os.Bundle

enum class DataMode {
    ONLINE,
    OFFLINE_SQLITE
}

enum class WidgetSizeTier {
    COMPACT_1X1,
    MEDIUM_CARD,
    EXPANDED_PORTRAIT,
    EXPANDED_LANDSCAPE
}

object GuppyConstants {
    val ELEMENTS: List<Pair<String, String>> = listOf(
        "Всі стихії" to "",
        "🔥 Вогонь" to "Вогонь",
        "💧 Вода" to "Вода",
        "🌿 Трава" to "Трава",
        "⚡ Електрика" to "Електрика",
        "🔮 Психіка" to "Психіка",
        "🥊 Бій" to "Бій",
        "🌑 Темрява" to "Темрява",
        "⚙️ Метал" to "Метал",
        "🐉 Дракон" to "Дракон",
        "🧚 Фея" to "Фея",
        "⭐ Безбарвний" to "Безбарвний"
    )

    val SUPERTYPES: List<Pair<String, String>> = listOf(
        "Усі типи карток" to "",
        "Покемон" to "Покемон",
        "Тренер" to "Тренер",
        "Енергія" to "Енергія"
    )

    val INTERVALS: List<Pair<String, Int>> = listOf(
        "Вручну / при розблокуванні" to 0,
        "⚡ 1 сек (слайдшоу)" to 1,
        "⚡ 2 сек (слайдшоу)" to 2,
        "⚡ 5 сек (слайдшоу)" to 5,
        "⚡ 10 сек (слайдшоу)" to 10,
        "⏱️ 30 сек" to 30,
        "⏱️ 1 хв" to 60,
        "⏱️ 5 хв" to 300,
        "🔋 15 хв (економний)" to 900,
        "🔋 1 год (економний)" to 3600
    )

    val QUICK_CYCLE_INTERVALS: List<Int> = listOf(0, 1, 2, 5, 10, 900)

    fun nextQuickInterval(currentSec: Int): Int {
        val idx = QUICK_CYCLE_INTERVALS.indexOf(currentSec)
        return if (idx >= 0) {
            QUICK_CYCLE_INTERVALS[(idx + 1) % QUICK_CYCLE_INTERVALS.size]
        } else {
            QUICK_CYCLE_INTERVALS[1] // 1s
        }
    }

    fun formatIntervalShort(sec: Int): String = when {
        sec <= 0 -> "⏱️"
        sec < 60 -> "⏱️${sec}с"
        sec < 3600 -> "⏱️${sec / 60}хв"
        else -> "⏱️${sec / 3600}г"
    }
}

data class CardRecord(
    val id: String,
    val nameEn: String,
    val nameUk: String,
    val supertype: String,
    val element: String,
    val hp: String,
    val setNameUa: String,
    val cardNumber: String,
    val rarity: String,
    val seasonEra: String,
    val priceUah: Double,
    val priceUsd: Double,
    val rulesSummary: String,
    val attacksText: String,
    val isFavorite: Boolean = false
) {
    val displayTitle: String
        get() = nameUk.ifBlank { nameEn.ifBlank { id } }

    val subtitleLine: String
        get() = buildList {
            if (hp.isNotBlank() && hp != "0") add("HP $hp")
            if (element.isNotBlank()) add(element)
            if (setNameUa.isNotBlank()) add(setNameUa)
            if (priceUah > 0.0) add("${priceUah.toInt()} ₴")
        }.joinToString(" • ")

    val cleanRulesSummary: String
        get() {
            var s = rulesSummary.trim()
            if (s.isEmpty()) return ""
            if (attacksText.isNotBlank()) {
                s = s.replace(Regex("^Покемон:\\s*[^.]+?\\([^)]*HP:[^)]*\\)\\.?\\s*", RegexOption.IGNORE_CASE), "")
                s = s.replace(Regex("Атака\\s*\\[[^\\]]+][\\s\\S]*$", RegexOption.IGNORE_CASE), "")
                s = s.trim('.', ' ', '\n', '\r', '\t')
            } else if (supertype == "Тренер" || supertype == "Trainer" || supertype == "Енергія" || supertype == "Energy") {
                s = s.replace(Regex("^Покемон:\\s*[^.]+?\\.\\s*", RegexOption.IGNORE_CASE), "").trim()
            }
            return s
        }

    val bodyText: String
        get() = buildString {
            if (attacksText.isNotBlank()) append(attacksText)
            val cleaned = cleanRulesSummary
            if (cleaned.isNotBlank()) {
                if (isNotEmpty()) append("\n\n")
                append(cleaned)
            }
        }.ifBlank { "$supertype • $rarity" }
}

data class FilterConfig(
    val element: String = "",
    val supertype: String = "",
    val rarity: String = "",
    val searchQuery: String = "",
    val onlyFavorites: Boolean = false,
    val switchIntervalSec: Int = 900, // 0 = on screen unlock only, else seconds (1..3600)
    val showOverlay: Boolean = true,
    val syncWallpaperWithWidget: Boolean = true
)

object WidgetLayoutCalculator {
    fun resolveWidgetDp(options: Bundle, isLandscape: Boolean): Pair<Int, Int> {
        val minW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
        val maxW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, 0)
        val minH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0)
        val maxH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0)
        return if (!isLandscape) {
            val w = if (minW > 0) minW else 160
            val h = if (maxH > 0) maxH else if (minH > 0) minH else 200
            w to h
        } else {
            val w = if (maxW > 0) maxW else if (minW > 0) minW else 240
            val h = if (minH > 0) minH else 160
            w to h
        }
    }

    fun resolveTier(widthDp: Int, heightDp: Int): WidgetSizeTier {
        return when {
            widthDp < 120 || heightDp < 120 -> WidgetSizeTier.COMPACT_1X1
            (widthDp >= 220 || heightDp >= 290) && widthDp > (heightDp * 1.12f) && heightDp < 280 ->
                WidgetSizeTier.EXPANDED_LANDSCAPE
            widthDp >= 220 || heightDp >= 290 -> WidgetSizeTier.EXPANDED_PORTRAIT
            else -> WidgetSizeTier.MEDIUM_CARD
        }
    }

    fun targetBitmapPixels(tier: WidgetSizeTier): Pair<Int, Int> {
        return when (tier) {
            WidgetSizeTier.COMPACT_1X1 -> 360 to 504
            WidgetSizeTier.MEDIUM_CARD -> 520 to 728
            WidgetSizeTier.EXPANDED_PORTRAIT -> 740 to 1036
            WidgetSizeTier.EXPANDED_LANDSCAPE -> 560 to 784
        }
    }
}

object TcgdexUrlResolver {
    private val NO_SCAN_SETS = setOf("me55c", "mcd14", "mcd15", "mcd17", "mcd18")

    private val TCGDEX_DIRECT_SETS = mapOf(
        "me2pt5" to ("me" to "me02.5"),
        "me3" to ("me" to "me03"),
        "me4" to ("me" to "me04"),
        "me5" to ("me" to "me05"),
        "me6" to ("me" to "me06"),
        "me55" to ("me" to "30th")
    )

    private val SERIES_PREFIXES = listOf(
        "swsh" to "swsh",
        "hgss" to "hgss",
        "ecard" to "ecard",
        "base" to "base",
        "gym" to "gym",
        "neo" to "neo",
        "sm" to "sm",
        "xy" to "xy",
        "bw" to "bw",
        "pl" to "pl",
        "dp" to "dp",
        "ex" to "ex"
    )

    fun extractSetAndNum(cardId: String): Pair<String, String>? {
        val trimmed = cardId.trim()
        val dash = trimmed.lastIndexOf('-')
        if (dash <= 0 || dash >= trimmed.length - 1) return null
        val setCode = trimmed.substring(0, dash).trim()
        val num = trimmed.substring(dash + 1).substringBefore('/').trim()
        if (setCode.isEmpty() || num.isEmpty()) return null
        return setCode to num
    }

    fun buildCandidateUrls(cardId: String, preferHiRes: Boolean = true): List<String> {
        val (rawSet, rawNum) = extractSetAndNum(cardId) ?: return emptyList()
        val lowSet = rawSet.lowercase()
        if (NO_SCAN_SETS.contains(lowSet)) return emptyList()

        TCGDEX_DIRECT_SETS[lowSet]?.let { (serie, tSet) ->
            val padded = if (rawNum.all { it.isDigit() } && rawNum.length < 3) {
                rawNum.padStart(3, '0')
            } else {
                rawNum
            }
            return listOf("https://assets.tcgdex.net/en/$serie/$tSet/$padded/high.webp")
        }

        val urls = LinkedHashSet<String>()
        if (preferHiRes) {
            urls.add("https://images.pokemontcg.io/$rawSet/${rawNum}_hires.png")
        }
        urls.add("https://images.pokemontcg.io/$rawSet/$rawNum.png")

        val setPairs = mutableListOf<Pair<String, String>>()
        when {
            lowSet == "rsv10pt5" -> {
                setPairs.add("sv" to "sv10.5w")
                setPairs.add("sv" to "sv10.5b")
            }
            lowSet == "zsv10pt5" -> {
                setPairs.add("sv" to "sv10.5b")
                setPairs.add("sv" to "sv10.5w")
            }
            lowSet == "me55" -> {
                setPairs.add("me" to "30th")
            }
            lowSet.startsWith("me") -> {
                val rest = lowSet.removePrefix("me").replace("pt", ".")
                val first = rest.substringBefore('.')
                if (first.length == 1 && first.all { it.isDigit() }) {
                    setPairs.add("me" to "me0$rest")
                }
                setPairs.add("me" to "me$rest")
            }
            lowSet.startsWith("sv") -> {
                val rest = lowSet.removePrefix("sv").replace("pt", ".")
                val first = rest.substringBefore('.')
                if (first.length == 1 && first.all { it.isDigit() }) {
                    setPairs.add("sv" to "sv0$rest")
                }
                setPairs.add("sv" to "sv$rest")
            }
            else -> {
                val norm = lowSet.replace("pt", ".")
                for ((pref, serie) in SERIES_PREFIXES) {
                    if (lowSet.startsWith(pref)) {
                        setPairs.add(serie to norm)
                        break
                    }
                }
            }
        }

        val numVariants = buildList {
            if (rawNum.all { it.isDigit() } && rawNum.length < 3) {
                add(rawNum.padStart(3, '0'))
            }
            add(rawNum)
        }

        for ((serie, tSet) in setPairs) {
            for (n in numVariants) {
                urls.add("https://assets.tcgdex.net/en/$serie/$tSet/$n/high.webp")
            }
        }
        return urls.toList()
    }
}
