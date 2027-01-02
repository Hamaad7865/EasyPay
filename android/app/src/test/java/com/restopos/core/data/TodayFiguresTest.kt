package com.restopos.core.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TodayFiguresTest {
    @Test fun `a quiet morning still has ten hours`() {
        val h = TodayFigures.hours(8, emptyMap(), emptyMap(), emptyMap())
        assertEquals((8..17).toList(), h.map { it.hour })
        assertEquals((9..17).toList(), h.filter { it.ahead }.map { it.hour })
        assertEquals((14..23).toList(), TodayFigures.hours(22, emptyMap(), emptyMap(), emptyMap()).map { it.hour })
    }

    @Test fun `a sale just after midnight and one before the next are the whole day`() {
        val h = TodayFigures.hours(23, mapOf(1 to 1_809_750L, 23 to 320_000L), mapOf(1 to 7, 23 to 2), emptyMap())
        assertEquals((1..23).toList(), h.map { it.hour })
        assertEquals(7, h.first().sales); assertEquals(320_000L, h.last().amount)
    }

    @Test fun `last week's hours reach ahead of now`() {
        val h = TodayFigures.hours(14, mapOf(10 to 5000L), mapOf(10 to 1), mapOf(9 to 100L, 18 to 700L))
        assertEquals(9, h.first().hour); assertEquals(18, h.last().hour)
        assertEquals(700L, h.last().before); assertTrue(h.last().ahead && !h.first { it.hour == 14 }.ahead)
    }

    @Test fun `shares add up to a hundred`() {
        assertEquals(listOf(34, 33, 33), TodayFigures.shares(linkedMapOf("a" to 100L, "b" to 100L, "c" to 100L)).map { it.pct })
        assertEquals(listOf("Cash" to 87, "On account" to 13), TodayFigures.shares(mapOf("On account" to 286_000L, "Cash" to 1_843_750L)).map { it.label to it.pct })
    }

    @Test fun `what was given back has no share`() {
        val s = TodayFigures.shares(mapOf("Cash" to -500L, "Card" to 1000L, "Juice" to 0L))
        assertEquals(listOf("Card", "Cash"), s.map { it.label }); assertEquals(listOf(100, null), s.map { it.pct })
        assertEquals(listOf(null), TodayFigures.shares(mapOf("Cash" to -500L)).map { it.pct })
    }

    @Test fun `the scale is round and holds everything`() {
        assertEquals(listOf(0L), TodayFigures.scale(0, 0))
        assertEquals(listOf(0L, 500_000L, 1_000_000L, 1_500_000L, 2_000_000L), TodayFigures.scale(0, 1_809_750))
        listOf(0L to 1L, -1L to 0L, -1_068_500L to 320_000L, 0L to 99_999_999_999L, -40L to 50L).forEach { (a, b) ->
            val s = TodayFigures.scale(a, b)
            assertTrue("$a..$b: $s", s.first() <= a && s.last() >= b && 0L in s && s.size in 2..5)
        }
    }

    @Test fun `ticks are short`() {
        assertEquals(listOf("0", "500", "5,000", "20k", "1.5M", "-2,000"), listOf(0L, 50_000L, 500_000L, 2_000_000L, 150_000_000L, -200_000L).map { TodayFigures.tick(it) })
    }
}
