package com.restopos.core.data

import java.util.Locale

// The arithmetic behind the Today screen, apart from the database and the
// screen: each hour beside the same hour a week ago, shares that add up, and
// the scale the chart is drawn on. Money is cents.
object TodayFigures {
    // An hour of the day: what it came to (refunds off), how many sales it had,
    // and what the same hour came to a week ago. ahead: it has not begun yet.
    data class Hour(val hour: Int, val amount: Long, val sales: Int, val before: Long, val ahead: Boolean = false)

    // A part of the whole. pct is null where a share means nothing: what was
    // given back is more than what came in.
    data class Share(val label: String, val amount: Long, val pct: Int?)

    // From the first hour something was sold, today or a week ago, to this one,
    // or to the end of last week's day, which shows what may still come. Ten
    // hours at the least, so that a morning is not two bars across a screen.
    fun hours(now: Int, amounts: Map<Int, Long>, sales: Map<Int, Int>, before: Map<Int, Long>): List<Hour> {
        val known = amounts.keys + before.keys + now
        val last = known.max().coerceAtLeast((known.min() + 9).coerceAtMost(23))
        return (minOf(known.min(), last - 9)..last).map { Hour(it, amounts[it] ?: 0, sales[it] ?: 0, before[it] ?: 0, ahead = it > now) }
    }

    // Largest first. The shares are of what came in, and add up to 100 exactly:
    // the points lost in rounding go to those that lost the most.
    fun shares(parts: Map<String, Long>): List<Share> {
        val rows = parts.entries.filter { it.value != 0L }.sortedByDescending { it.value }
        val whole = rows.sumOf { it.value.coerceAtLeast(0) }
        if (whole <= 0) return rows.map { Share(it.key, it.value, null) }
        val exact = rows.map { if (it.value > 0) it.value * 100.0 / whole else 0.0 }
        val pct = exact.map { it.toInt() }.toIntArray()
        rows.indices.filter { rows[it].value > 0 }.sortedByDescending { exact[it] - pct[it] }.take((100 - pct.sum()).coerceAtLeast(0)).forEach { pct[it] += 1 }
        return rows.mapIndexed { i, r -> Share(r.key, r.value, if (r.value > 0) pct[i] else null) }
    }

    // Where the chart's lines are drawn: round figures from at or under the
    // least value to at or over the greatest, nothing among them, a few at most.
    fun scale(least: Long, most: Long): List<Long> {
        val low = least.coerceAtMost(0); val high = most.coerceAtLeast(0)
        if (low == high) return listOf(0)
        var step = 100L // a rupee
        while (true) {
            for (m in longArrayOf(1, 2, 5)) {
                val s = step * m
                val down = -((-low + s - 1) / s); val up = (high + s - 1) / s
                if (up - down <= 4) return (down..up).map { it * s }
            }
            step *= 10
        }
    }

    // An amount on the chart's edge: 500, 2,000, 20k, 1.5M
    fun tick(cents: Long): String {
        val r = Math.abs(cents) / 100
        fun cut(v: Double) = "%.1f".format(Locale.US, v).removeSuffix(".0")
        val body = when { r >= 1_000_000 -> cut(r / 1_000_000.0) + "M"; r >= 10_000 -> cut(r / 1000.0) + "k"; else -> "%,d".format(Locale.US, r) }
        return if (cents < 0) "-$body" else body
    }
}
