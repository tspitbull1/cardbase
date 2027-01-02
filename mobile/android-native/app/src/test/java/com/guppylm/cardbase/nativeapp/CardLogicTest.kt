package com.guppylm.cardbase.nativeapp

import com.guppylm.cardbase.nativeapp.data.CardRecord
import com.guppylm.cardbase.nativeapp.data.CardRepository
import com.guppylm.cardbase.nativeapp.data.FilterConfig
import com.guppylm.cardbase.nativeapp.data.GuppyConstants
import com.guppylm.cardbase.nativeapp.data.TcgdexUrlResolver
import com.guppylm.cardbase.nativeapp.data.WidgetLayoutCalculator
import com.guppylm.cardbase.nativeapp.data.WidgetSizeTier
import com.guppylm.cardbase.nativeapp.data.normalizeSearchText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class CardLogicTest {

    private fun sampleCard(
        id: String = "dp6-15",
        nameEn: String = "Regigigas",
        nameUk: String = "Регігігас",
        supertype: String = "Покемон",
        element: String = "Безбарвний",
        hp: String = "120",
        setNameUa: String = "Пробудження Легенд",
        cardNumber: String = "15",
        rarity: String = "Rare",
        seasonEra: String = "DP",
        priceUah: Double = 656.0,
        priceUsd: Double = 16.0,
        rulesSummary: String = "",
        attacksText: String = ""
    ) = CardRecord(
        id = id,
        nameEn = nameEn,
        nameUk = nameUk,
        supertype = supertype,
        element = element,
        hp = hp,
        setNameUa = setNameUa,
        cardNumber = cardNumber,
        rarity = rarity,
        seasonEra = seasonEra,
        priceUah = priceUah,
        priceUsd = priceUsd,
        rulesSummary = rulesSummary,
        attacksText = attacksText
    )

    @Test
    fun testTcgdexFallbackCandidates() {
        val base4 = TcgdexUrlResolver.buildCandidateUrls("base1-4")
        assertTrue(base4.contains("https://images.pokemontcg.io/base1/4_hires.png"))
        assertTrue(base4.contains("https://images.pokemontcg.io/base1/4.png"))
        assertTrue(base4.contains("https://assets.tcgdex.net/en/base/base1/004/high.webp"))

        val sv85 = TcgdexUrlResolver.buildCandidateUrls("sv8pt5-15")
        assertTrue(sv85.contains("https://assets.tcgdex.net/en/sv/sv08.5/015/high.webp"))

        val rsv = TcgdexUrlResolver.buildCandidateUrls("rsv10pt5-4")
        assertTrue(rsv.contains("https://assets.tcgdex.net/en/sv/sv10.5w/004/high.webp"))

        val swsh10tg = TcgdexUrlResolver.buildCandidateUrls("swsh10tg-TG01")
        assertTrue(swsh10tg.contains("https://assets.tcgdex.net/en/swsh/swsh10/TG01/high.webp"))

        val cel25 = TcgdexUrlResolver.buildCandidateUrls("cel25-1")
        assertTrue(cel25.contains("https://assets.tcgdex.net/en/swsh/cel25/001/high.webp"))

        val cel25c = TcgdexUrlResolver.buildCandidateUrls("cel25c-4_A")
        assertTrue(cel25c.contains("https://assets.tcgdex.net/en/swsh/cel25/4_A/high.webp"))

        val gg = TcgdexUrlResolver.buildCandidateUrls("swsh12pt5gg-GG01")
        assertTrue(gg.contains("https://assets.tcgdex.net/en/swsh/swsh12.5/GG01/high.webp"))

        val sm35 = TcgdexUrlResolver.buildCandidateUrls("sm35-45")
        assertTrue(sm35.contains("https://assets.tcgdex.net/en/sm/sm3.5/045/high.webp"))

        val pgo = TcgdexUrlResolver.buildCandidateUrls("pgo-76")
        assertTrue(pgo.contains("https://assets.tcgdex.net/en/swsh/pgo/076/high.webp"))

        val slash = TcgdexUrlResolver.extractSetAndNum("bw10-29/101")
        assertEquals("bw10" to "29", slash)
    }

    @Test
    fun testResponsiveWidgetSizeTiers() {
        assertEquals(WidgetSizeTier.COMPACT_1X1, WidgetLayoutCalculator.resolveTier(70, 70))
        assertEquals(WidgetSizeTier.COMPACT_1X1, WidgetLayoutCalculator.resolveTier(110, 140))
        assertEquals(WidgetSizeTier.MEDIUM_CARD, WidgetLayoutCalculator.resolveTier(160, 180))
        assertEquals(WidgetSizeTier.EXPANDED_PORTRAIT, WidgetLayoutCalculator.resolveTier(320, 560))
        assertEquals(WidgetSizeTier.EXPANDED_PORTRAIT, WidgetLayoutCalculator.resolveTier(180, 320))
        assertEquals(WidgetSizeTier.EXPANDED_LANDSCAPE, WidgetLayoutCalculator.resolveTier(320, 160))
        assertEquals(WidgetSizeTier.EXPANDED_LANDSCAPE, WidgetLayoutCalculator.resolveTier(280, 200))
    }

    @Test
    fun testFastIntervalHelpers() {
        assertEquals(1, GuppyConstants.nextQuickInterval(0))
        assertEquals(2, GuppyConstants.nextQuickInterval(1))
        assertEquals(5, GuppyConstants.nextQuickInterval(2))
        assertEquals(10, GuppyConstants.nextQuickInterval(5))
        assertEquals(900, GuppyConstants.nextQuickInterval(10))
        assertEquals(0, GuppyConstants.nextQuickInterval(900))
        assertEquals(1, GuppyConstants.nextQuickInterval(30))

        assertEquals("⏱️", GuppyConstants.formatIntervalShort(0))
        assertEquals("⏱️5с", GuppyConstants.formatIntervalShort(5))
        assertEquals("⏱️15хв", GuppyConstants.formatIntervalShort(900))
        assertEquals("⏱️1г", GuppyConstants.formatIntervalShort(3600))
    }

    @Test
    fun testElementFilterMatchesDatabaseNames() {
        val values = GuppyConstants.ELEMENTS.map { it.second }
        assertTrue(values.contains("Електрика"))
        assertTrue(values.contains("Психіка"))
        assertTrue(values.contains("Бій"))
        assertTrue(values.contains("Фея"))
        assertFalse(values.contains("Блискавка"))
        assertFalse(values.contains("Психо"))
        assertFalse(values.contains("Боротьба"))
    }

    @Test
    fun testSqlWhereBuilder() {
        val (where1, args1) = CardRepository.buildWhereClause(
            FilterConfig(element = "Вогонь", supertype = "Покемон"),
            emptySet()
        )
        assertEquals("primary_element = ? AND supertype = ?", where1)
        assertEquals(listOf("Вогонь", "Покемон"), args1.toList())

        val (whereFavEmpty, argsFavEmpty) = CardRepository.buildWhereClause(
            FilterConfig(onlyFavorites = true),
            emptySet()
        )
        assertEquals("1 = 0", whereFavEmpty)
        assertTrue(argsFavEmpty.isEmpty())

        val (whereFav, argsFav) = CardRepository.buildWhereClause(
            FilterConfig(onlyFavorites = true),
            setOf("base1-4", "base1-58")
        )
        assertTrue(whereFav.contains("id IN (?,?)"))
        assertEquals(2, argsFav.size)
    }

    @Test
    fun testEnergyAndTrainerElementFiltering() {
        val (whereEnergyFire, argsEnergyFire) = CardRepository.buildWhereClause(
            FilterConfig(element = "Вогонь", supertype = "Енергія"),
            emptySet()
        )
        assertEquals("LOWER(name_en) LIKE ? AND supertype = ?", whereEnergyFire)
        assertEquals(listOf("%fire energy%", "Енергія"), argsEnergyFire.toList())

        val (whereTrainerFire, argsTrainerFire) = CardRepository.buildWhereClause(
            FilterConfig(element = "Вогонь", supertype = "Тренер"),
            emptySet()
        )
        assertEquals("supertype = ?", whereTrainerFire)
        assertEquals(listOf("Тренер"), argsTrainerFire.toList())

        val fireEnergy = sampleCard(
            id = "sv1-258",
            nameEn = "Basic Fire Energy",
            nameUk = "Базова Вогняна Енергія",
            supertype = "Енергія",
            element = "Енергія",
            cardNumber = "258"
        )
        val waterEnergy = sampleCard(
            id = "sv1-259",
            nameEn = "Basic Water Energy",
            nameUk = "Базова Водяна Енергія",
            supertype = "Енергія",
            element = "Енергія",
            cardNumber = "259"
        )
        val trainer = sampleCard(
            id = "sv1-189",
            nameEn = "Professor's Research",
            nameUk = "Дослідження Професора",
            supertype = "Тренер",
            element = "Тренер",
            cardNumber = "189"
        )
        val pool = listOf(fireEnergy, waterEnergy, trainer)

        val energyMatches = CardRepository.filterCards(
            pool,
            FilterConfig(element = "Вогонь", supertype = "Енергія")
        )
        assertEquals(listOf("sv1-258"), energyMatches.map { it.id })

        val trainerMatches = CardRepository.filterCards(
            pool,
            FilterConfig(element = "Вогонь", supertype = "Тренер")
        )
        assertEquals(listOf("sv1-189"), trainerMatches.map { it.id })

        val cardNumberMatches = CardRepository.filterCards(
            pool,
            FilterConfig(searchQuery = "259")
        )
        assertEquals(listOf("sv1-259"), cardNumberMatches.map { it.id })
    }

    @Test
    fun testNoScanAndDirectTcgdexSets() {
        assertTrue(TcgdexUrlResolver.buildCandidateUrls("me55c-1").isEmpty())
        assertTrue(TcgdexUrlResolver.buildCandidateUrls("mcd14-1").isEmpty())

        val me1 = TcgdexUrlResolver.buildCandidateUrls("me1-1")
        assertEquals(listOf("https://assets.tcgdex.net/en/me/me01/001/high.webp"), me1)

        val me2 = TcgdexUrlResolver.buildCandidateUrls("me2-42")
        assertEquals(listOf("https://assets.tcgdex.net/en/me/me02/042/high.webp"), me2)

        val me55 = TcgdexUrlResolver.buildCandidateUrls("me55-1")
        assertEquals(listOf("https://assets.tcgdex.net/en/me/30th/001/high.webp"), me55)

        val me3 = TcgdexUrlResolver.buildCandidateUrls("me3-12")
        assertEquals(listOf("https://assets.tcgdex.net/en/me/me03/012/high.webp"), me3)
    }

    @Test
    fun testSearchNormalizationApostrophesAndLocaleRoot() {
        assertEquals(normalizeSearchText("Фарфеч'д"), normalizeSearchText("Фарфеч’д"))
        assertEquals(normalizeSearchText("Фарфеч'д"), normalizeSearchText("Фарфечʼд"))
        assertEquals(normalizeSearchText("Фарфеч'д"), normalizeSearchText("Фарфечʻд"))
        assertEquals(normalizeSearchText("Фарфеч'д"), normalizeSearchText("Фарфеч`д"))

        val prevLocale = Locale.getDefault()
        try {
            Locale.setDefault(Locale("tr", "TR"))
            assertEquals("pikachu", normalizeSearchText("  PIKACHU  "))
            assertEquals("professor's research", normalizeSearchText("PROFESSOR’S RESEARCH"))
        } finally {
            Locale.setDefault(prevLocale)
        }

        val farfetchd = sampleCard(
            id = "base1-27",
            nameEn = "Farfetch'd",
            nameUk = "Фарфеч'д",
            cardNumber = "27"
        )
        val matched = CardRepository.filterCards(
            listOf(farfetchd),
            FilterConfig(searchQuery = "фарфеч’д")
        )
        assertEquals(1, matched.size)
    }

    @Test
    fun testSubOneUahPriceFormatting() {
        val cheap = sampleCard(id = "neo4-109", priceUah = 0.83)
        assertEquals("0.83 ₴", cheap.formattedPriceUah)
        assertTrue(cheap.subtitleLine.contains("0.83 ₴"))
        assertFalse(cheap.subtitleLine.contains("0 ₴"))

        val normal = sampleCard(id = "dp6-15", priceUah = 656.0)
        assertEquals("656 ₴", normal.formattedPriceUah)
        assertTrue(normal.subtitleLine.contains("656 ₴"))

        val zero = sampleCard(id = "base1-1", priceUah = 0.0)
        assertEquals("", zero.formattedPriceUah)
        assertFalse(zero.subtitleLine.contains("₴"))
    }

    @Test
    fun testCardRecordBodyTextDeduplicatesAttacksAndStripsAllHeaders() {
        val regigigas = sampleCard(
            id = "dp6-15",
            rulesSummary = "Покемон: Регігігас (HP: 120, Тип: Colorless). [Поке-здібність: Повільний старт] Не може атакувати. Атака [Стискаючий Хват] (Шкода: 120): 40 замість 120.",
            attacksText = "⚔️ Стискаючий Хват (120): 40 замість 120."
        )
        assertFalse(regigigas.bodyText.contains("Атака ["))
        assertFalse(regigigas.bodyText.contains("HP: 120"))
        assertTrue(regigigas.bodyText.contains("[Поке-здібність: Повільний старт]"))

        val trainerLegacy = regigigas.copy(
            id = "xy6-107",
            supertype = "Тренер",
            rulesSummary = "Покемон: Валлі. Шукай у колоді еволюцію.",
            attacksText = ""
        )
        assertEquals("Шукай у колоді еволюцію.", trainerLegacy.bodyText)

        val trainerReal = regigigas.copy(
            id = "sv1-189",
            supertype = "Тренер",
            rulesSummary = "Тренер: Дослідження Професора. Скинь руку та візьми 7 карток.",
            attacksText = ""
        )
        assertEquals("Скинь руку та візьми 7 карток.", trainerReal.cleanRulesSummary)

        val energyReal = regigigas.copy(
            id = "sv1-258",
            supertype = "Енергія",
            rulesSummary = "Енергія: Базова Вогняна Енергія. Надає 1 вогняну енергію.",
            attacksText = ""
        )
        assertEquals("Надає 1 вогняну енергію.", energyReal.cleanRulesSummary)

        val zeroAttackPokemon = regigigas.copy(
            id = "ex1-50",
            supertype = "Покемон",
            rulesSummary = "Покемон: Воббаффет (HP: 80, Тип: Psychic). [Поке-тіло: Захист] Запобігає шкоді.",
            attacksText = ""
        )
        assertEquals("[Поке-тіло: Захист] Запобігає шкоді.", zeroAttackPokemon.cleanRulesSummary)

        val pokemonWithoutHp = regigigas.copy(
            id = "base1-58",
            supertype = "Покемон",
            rulesSummary = "Покемон: Пікачу. [Здібність: Статика] Може паралізувати. Атака [Удар] (Шкода: 20): Підкинь монету.",
            attacksText = "⚔️ Удар (20): Підкинь монету."
        )
        assertEquals("[Здібність: Статика] Може паралізувати", pokemonWithoutHp.cleanRulesSummary)
    }
}
