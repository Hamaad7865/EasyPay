package com.restopos.feature.today

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.restopos.core.common.Money
import com.restopos.core.data.TodayFigures
import com.restopos.core.ui.Motion
import com.restopos.core.ui.T
import com.restopos.core.ui.V
import java.util.Locale

private fun said(hour: Int) = "%02d:00".format(Locale.US, hour % 24)
private val PLOT = 232.dp
private val AXIS = 28.dp // under the plot, for the hours

// The day hour by hour, each bar with a mark across it where the same hour
// stood a week ago, on through the hours still to come. The line over the
// chart says one hour in full: the busiest, or the one tapped (or under the
// mouse). So no amount is ever squeezed in above a bar.
@Composable
fun DayChart(hours: List<TodayFigures.Hour>, weekday: String, modifier: Modifier = Modifier, lines: Int = 1) {
    var picked by remember { mutableStateOf<Int?>(null) }
    var under by remember { mutableStateOf<Int?>(null) }
    val busiest = hours.maxByOrNull { it.amount }?.takeIf { it.amount > 0 }
    val told = hours.firstOrNull { it.hour == (under ?: picked) }
    val compared = hours.any { it.before != 0L }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            T("Sales by hour", 17.sp, 700, modifier = Modifier.weight(1f))
            if (compared) {
                Box(Modifier.width(16.dp).height(2.dp).background(V.Text2))
                T("Last $weekday", 13.sp, 500, V.Text2)
            }
        }
        T(
            when {
                told != null -> listOfNotNull(
                    "${said(told.hour)} to ${said(told.hour + 1)}",
                    if (told.ahead) "still to come" else Money.format(told.amount),
                    if (told.ahead) null else if (told.sales == 1) "1 sale" else "${told.sales} sales",
                    if (compared) "last $weekday ${Money.format(told.before)}" else null,
                ).joinToString(" · ")
                busiest != null -> "Busiest from ${said(busiest.hour)} to ${said(busiest.hour + 1)} · ${Money.format(busiest.amount)}"
                else -> "No sales yet today"
            },
            // as tall for a short line as for a long one: the chart does not move under the finger
            14.sp, 500, V.Text2, Modifier.height(20.dp * lines), lines = lines, height = 20.sp,
        )
        Plot(hours, told?.hour, Modifier.fillMaxWidth().height(PLOT + AXIS), onUnder = { under = it }) { h -> picked = if (picked == h) null else h }
    }
}

@Composable
private fun Plot(hours: List<TodayFigures.Hour>, lit: Int?, modifier: Modifier, onUnder: (Int?) -> Unit, onTap: (Int) -> Unit) {
    val ruler = rememberTextMeasurer()
    val small = TextStyle(color = V.Text2, fontSize = 12.sp, fontWeight = FontWeight.Medium)
    val strong = TextStyle(color = V.Text, fontSize = 12.sp, fontWeight = FontWeight.Bold)
    val marks = remember(hours) { TodayFigures.scale(hours.minOfOrNull { minOf(it.amount, it.before) } ?: 0, hours.maxOfOrNull { maxOf(it.amount, it.before) } ?: 0) }
    val edges = remember(marks, small) { marks.map { ruler.measure(TodayFigures.tick(it), small) } }
    val names = remember(hours, small) { hours.map { ruler.measure(said(it.hour), if (it.hour == hours.lastOrNull { h -> !h.ahead }?.hour) strong else small) } }
    val edge = (edges.maxOfOrNull { it.size.width } ?: 0).toFloat()
    val now = hours.indexOfLast { !it.ahead }
    // the bars rise once, when the page opens; a sale rung up later does not set them off again
    val rise = remember { Animatable(0f) }
    LaunchedEffect(Unit) { rise.animateTo(1f, Motion.enter(420)) }
    val bar = V.Blue; val loud = V.Cyan; val back = V.RedText; val line = V.RowLine; val base = V.Stroke2; val wash = V.Key2; val week = V.Text2; val ground = V.Panel
    val shown by rememberUpdatedState(hours)
    fun hit(x: Float, width: Int, gap: Float): Int? {
        val left = edge + gap
        return if (shown.isEmpty() || x < left || x >= width) null else shown[((x - left) / ((width - left) / shown.size)).toInt().coerceIn(shown.indices)].hour
    }
    Canvas(
        modifier.semantics {
            contentDescription = "Sales by hour. " + hours.filter { it.amount != 0L }.joinToString(". ") { "${said(it.hour)}, ${Money.format(it.amount)}" }.ifEmpty { "No sales yet today" }
        }.pointerInput(edge) { detectTapGestures { at -> hit(at.x, size.width, 12.dp.toPx())?.let(onTap) } }
            .pointerInput(edge) {
                // a mouse reads an hour by resting on it; a finger taps
                awaitPointerEventScope {
                    while (true) {
                        val e = awaitPointerEvent()
                        val p = e.changes.firstOrNull() ?: continue
                        if (p.type != PointerType.Mouse) continue
                        onUnder(if (e.type == PointerEventType.Exit) null else hit(p.position.x, size.width, 12.dp.toPx()))
                    }
                }
            },
    ) {
        if (hours.isEmpty()) return@Canvas
        val left = edge + 12.dp.toPx()
        val top = 12.dp.toPx() // room for half of the top figure
        val foot = size.height - AXIS.toPx()
        val span = (marks.last() - marks.first()).coerceAtLeast(1)
        fun y(v: Long) = if (marks.size == 1) foot else foot - (foot - top) * ((v - marks.first()).toFloat() / span)
        val slot = (size.width - left) / hours.size
        val zero = y(0)

        hours.indexOfFirst { it.hour == lit }.takeIf { it >= 0 }?.let { i ->
            drawRoundRect(wash, Offset(left + i * slot, top), Size(slot, foot - top), CornerRadius(6.dp.toPx()))
        }
        marks.forEachIndexed { i, m ->
            drawLine(if (m == 0L) base else line, Offset(left, y(m)), Offset(size.width, y(m)), 1.dp.toPx())
            val t = edges[i]
            drawText(t, topLeft = Offset(edge - t.size.width, y(m) - t.size.height / 2f))
        }
        val w = minOf(slot * 0.62f, 28.dp.toPx())
        hours.forEachIndexed { i, h ->
            val x = left + (i + 0.5f) * slot
            if (h.amount != 0L) {
                val tip = zero + (y(h.amount) - zero) * rise.value
                // a small sale beside a large one is still seen
                val tall = maxOf(Math.abs(zero - tip), 3.dp.toPx() * rise.value)
                val r = CornerRadius(minOf(4.dp.toPx(), tall, w / 2))
                val up = h.amount > 0
                val box = if (up) Rect(x - w / 2, zero - tall, x + w / 2, zero) else Rect(x - w / 2, zero, x + w / 2, zero + tall)
                val shape = Path().apply {
                    addRoundRect(if (up) RoundRect(box, topLeft = r, topRight = r) else RoundRect(box, bottomLeft = r, bottomRight = r))
                }
                drawPath(shape, if (!up) back else if (h.hour == lit) loud else bar)
            }
            if (h.before != 0L) {
                // edged in the panel's own colour, so that it reads across a bar too
                val m = minOf(slot * 0.86f, w + 10.dp.toPx()); val at = y(h.before)
                drawRect(ground, Offset(x - m / 2, at - 2.dp.toPx()), Size(m, 4.dp.toPx()))
                drawRect(week, Offset(x - m / 2, at - 1.dp.toPx()), Size(m, 2.dp.toPx()))
            }
        }
        // As many hours are named as there is room for, counted from this one, each in full.
        val room = (names.maxOf { it.size.width } + 14.dp.toPx())
        val every = listOf(1, 2, 3, 4, 6).firstOrNull { it * slot >= room } ?: 12
        names.forEachIndexed { i, t ->
            if (Math.floorMod(i - now, every) != 0) return@forEachIndexed
            val x = (left + (i + 0.5f) * slot - t.size.width / 2f).coerceIn(0f, (size.width - t.size.width).coerceAtLeast(0f))
            drawText(t, topLeft = Offset(x, foot + 10.dp.toPx()))
        }
    }
}
