package com.guppylm.cardbase.nativeapp

import com.guppylm.cardbase.nativeapp.data.CardRepository
import com.guppylm.cardbase.nativeapp.data.FilterConfig
import com.guppylm.cardbase.nativeapp.data.TcgdexUrlResolver
import com.guppylm.cardbase.nativeapp.data.WidgetLayoutCalculator
import com.guppylm.cardbase.nativeapp.data.WidgetSizeTier
import org.junit.Assert.assertEquals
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
        assertEquals(WidgetSizeTier.COMPACT_1X1, WidgetLayoutCalculator.resolveTier(100, 140))
        assertEquals(WidgetSizeTier.MEDIUM_CARD, WidgetLayoutCalculator.resolveTier(150, 180))
        assertEquals(WidgetSizeTier.EXPANDED_FULL, WidgetLayoutCalculator.resolveTier(250, 140))
        assertEquals(WidgetSizeTier.EXPANDED_FULL, WidgetLayoutCalculator.resolveTier(180, 320))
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
}
