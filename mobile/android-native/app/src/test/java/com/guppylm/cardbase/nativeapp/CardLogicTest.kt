package com.guppylm.cardbase.nativeapp

import com.guppylm.cardbase.nativeapp.data.CardRepository
import com.guppylm.cardbase.nativeapp.data.FilterConfig
import com.guppylm.cardbase.nativeapp.data.GuppyConstants
import com.guppylm.cardbase.nativeapp.data.TcgdexUrlResolver
import com.guppylm.cardbase.nativeapp.data.WidgetLayoutCalculator
import com.guppylm.cardbase.nativeapp.data.WidgetSizeTier
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CardLogicTest {

    @Test
    fun testTcgdexFallbackCandidates() {
        val me1 = TcgdexUrlResolver.buildCandidateUrls("me1-1")
        assertTrue(me1.contains("https://images.pokemontcg.io/me1/1_hires.png"))
        assertTrue(me1.contains("https://images.pokemontcg.io/me1/1.png"))
        assertTrue(me1.contains("https://assets.tcgdex.net/en/me/me01/001/high.webp"))

        val sv85 = TcgdexUrlResolver.buildCandidateUrls("sv8pt5-15")
        assertTrue(sv85.contains("https://assets.tcgdex.net/en/sv/sv08.5/015/high.webp"))

        val rsv = TcgdexUrlResolver.buildCandidateUrls("rsv10pt5-4")
        assertTrue(rsv.contains("https://assets.tcgdex.net/en/sv/sv10.5w/004/high.webp"))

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
    fun testNoScanAndDirectTcgdexSets() {
        assertTrue(TcgdexUrlResolver.buildCandidateUrls("me55c-1").isEmpty())
        assertTrue(TcgdexUrlResolver.buildCandidateUrls("mcd14-1").isEmpty())

        val me55 = TcgdexUrlResolver.buildCandidateUrls("me55-1")
        assertEquals(listOf("https://assets.tcgdex.net/en/me/30th/001/high.webp"), me55)

        val me3 = TcgdexUrlResolver.buildCandidateUrls("me3-12")
        assertEquals(listOf("https://assets.tcgdex.net/en/me/me03/012/high.webp"), me3)
    }

    @Test
    fun testCardRecordBodyTextDeduplicatesAttacks() {
        val regigigas = com.guppylm.cardbase.nativeapp.data.CardRecord(
            id = "dp6-15",
            nameEn = "Regigigas",
            nameUk = "Регігігас",
            supertype = "Покемон",
            element = "Безбарвний",
            hp = "120",
            setNameUa = "Пробудження Легенд",
            cardNumber = "15",
            rarity = "Rare",
            seasonEra = "DP",
            priceUah = 656.0,
            priceUsd = 16.0,
            rulesSummary = "Покемон: Регігігас (HP: 120, Тип: Colorless). [Поке-здібність: Повільний старт] Не може атакувати. Атака [Стискаючий Хват] (Шкода: 120): 40 замість 120.",
            attacksText = "⚔️ Стискаючий Хват (120): 40 замість 120."
        )
        assertFalse(regigigas.bodyText.contains("Атака ["))
        assertFalse(regigigas.bodyText.contains("HP: 120"))
        assertTrue(regigigas.bodyText.contains("[Поке-здібність: Повільний старт]"))

        val trainer = regigigas.copy(
            id = "xy6-107",
            supertype = "Тренер",
            rulesSummary = "Покемон: Валлі. Шукай у колоді еволюцію.",
            attacksText = ""
        )
        assertEquals("Шукай у колоді еволюцію.", trainer.bodyText)
    }
}
