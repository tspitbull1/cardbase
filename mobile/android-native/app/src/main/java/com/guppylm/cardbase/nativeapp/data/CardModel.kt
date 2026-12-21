package com.guppylm.cardbase.nativeapp.data

enum class DataMode {
    ONLINE,
    OFFLINE_SQLITE
}

enum class WidgetSizeTier {
    COMPACT_1X1,
    MEDIUM_CARD,
    EXPANDED_FULL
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

    val bodyText: String
        get() = buildString {
            if (attacksText.isNotBlank()) append(attacksText)
            if (rulesSummary.isNotBlank()) {
                if (isNotEmpty()) append("\n\n")
                append(rulesSummary)
            }
        }.ifBlank { "$supertype • $rarity" }
}

data class FilterConfig(
    val element: String = "",
    val supertype: String = "",
    val rarity: String = "",
    val searchQuery: String = "",
    val onlyFavorites: Boolean = false,
    val switchIntervalSec: Int = 900, // 0 = on screen unlock only, else seconds (10..3600)
    val showOverlay: Boolean = true,
    val syncWallpaperWithWidget: Boolean = true
)

object WidgetLayoutCalculator {
    fun resolveTier(minWidthDp: Int, minHeightDp: Int): WidgetSizeTier {
        return when {
            minWidthDp < 110 || minHeightDp < 95 -> WidgetSizeTier.COMPACT_1X1
            minWidthDp >= 220 && minHeightDp >= 120 -> WidgetSizeTier.EXPANDED_FULL
            minHeightDp >= 280 -> WidgetSizeTier.EXPANDED_FULL
            else -> WidgetSizeTier.MEDIUM_CARD
        }
    }

    fun targetBitmapPixels(tier: WidgetSizeTier): Pair<Int, Int> {
        return when (tier) {
            WidgetSizeTier.COMPACT_1X1 -> 220 to 308
            WidgetSizeTier.MEDIUM_CARD -> 420 to 588
            WidgetSizeTier.EXPANDED_FULL -> 640 to 896
        }
    }
}

object TcgdexUrlResolver {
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
        val urls = LinkedHashSet<String>()
        if (preferHiRes) {
            urls.add("https://images.pokemontcg.io/$rawSet/${rawNum}_hires.png")
        }
        urls.add("https://images.pokemontcg.io/$rawSet/$rawNum.png")

        val lowSet = rawSet.lowercase()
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
