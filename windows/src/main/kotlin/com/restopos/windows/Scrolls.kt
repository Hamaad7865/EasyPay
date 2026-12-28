package com.restopos.windows

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.gestures.FlingBehavior
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.ScrollableDefaults
import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.staggeredgrid.LazyStaggeredGridScope
import androidx.compose.foundation.lazy.staggeredgrid.LazyStaggeredGridState
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridCells
import androidx.compose.foundation.lazy.staggeredgrid.rememberLazyStaggeredGridState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlin.math.abs
import androidx.compose.foundation.horizontalScroll as composeHorizontalScroll
import androidx.compose.foundation.lazy.LazyColumn as ComposeLazyColumn
import androidx.compose.foundation.lazy.LazyRow as ComposeLazyRow
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid as ComposeLazyVerticalGrid
import androidx.compose.foundation.lazy.staggeredgrid.LazyVerticalStaggeredGrid as ComposeLazyVerticalStaggeredGrid
import androidx.compose.foundation.verticalScroll as composeVerticalScroll

// Everything that scrolls on the tablet scrolls here by the wheel, and by a
// drag as well: a finger on a Windows touch screen reaches the till as a
// mouse, and Compose does not scroll for a mouse that drags. The Android
// till's source is given these in place of Compose's own (WindowsEdits).
fun Modifier.dragScroll(state: ScrollableState, way: Orientation): Modifier = composed {
    val fling: FlingBehavior = ScrollableDefaults.flingBehavior()
    val scope = rememberCoroutineScope()
    pointerInput(state, way) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            val speed = VelocityTracker().apply { addPosition(down.uptimeMillis, down.position) }
            var gone = 0f
            var dragging = false
            while (true) {
                val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                // a field that is selecting, or a list inside this one that scrolls, has it already
                if (change.isConsumed) break
                if (!change.pressed) {
                    if (dragging) {
                        change.consume()
                        val v = speed.calculateVelocity().let { if (way == Orientation.Vertical) it.y else it.x }
                        if (abs(v) > 200) scope.launch { state.scroll { with(fling) { performFling(-v) } } }
                    }
                    break
                }
                val by = change.positionChange().let { if (way == Orientation.Vertical) it.y else it.x }
                speed.addPosition(change.uptimeMillis, change.position)
                gone += by
                // a finger is never quite still: under this it is a tap
                if (!dragging && abs(gone) > 14.dp.toPx() && (state.canScrollForward || state.canScrollBackward)) dragging = true
                if (dragging) { state.dispatchRawDelta(-by); change.consume() }
            }
        }
    }
}

fun Modifier.verticalScroll(state: ScrollState, enabled: Boolean = true): Modifier =
    if (enabled) dragScroll(state, Orientation.Vertical).composeVerticalScroll(state) else composeVerticalScroll(state, false)

fun Modifier.horizontalScroll(state: ScrollState, enabled: Boolean = true): Modifier =
    if (enabled) dragScroll(state, Orientation.Horizontal).composeHorizontalScroll(state) else composeHorizontalScroll(state, false)

@Composable
fun LazyColumn(
    modifier: Modifier = Modifier, state: LazyListState = rememberLazyListState(), contentPadding: PaddingValues = PaddingValues(0.dp),
    verticalArrangement: Arrangement.Vertical = Arrangement.Top, horizontalAlignment: Alignment.Horizontal = Alignment.Start,
    userScrollEnabled: Boolean = true, content: LazyListScope.() -> Unit,
) = ComposeLazyColumn(
    modifier.dragScroll(state, Orientation.Vertical), state, contentPadding, verticalArrangement = verticalArrangement,
    horizontalAlignment = horizontalAlignment, userScrollEnabled = userScrollEnabled, content = content,
)

@Composable
fun LazyRow(
    modifier: Modifier = Modifier, state: LazyListState = rememberLazyListState(), contentPadding: PaddingValues = PaddingValues(0.dp),
    horizontalArrangement: Arrangement.Horizontal = Arrangement.Start, verticalAlignment: Alignment.Vertical = Alignment.Top, content: LazyListScope.() -> Unit,
) = ComposeLazyRow(
    modifier.dragScroll(state, Orientation.Horizontal), state, contentPadding, horizontalArrangement = horizontalArrangement, verticalAlignment = verticalAlignment, content = content,
)

@Composable
fun LazyVerticalGrid(
    columns: GridCells, modifier: Modifier = Modifier, state: LazyGridState = rememberLazyGridState(), contentPadding: PaddingValues = PaddingValues(0.dp),
    verticalArrangement: Arrangement.Vertical = Arrangement.Top, horizontalArrangement: Arrangement.Horizontal = Arrangement.Start, content: LazyGridScope.() -> Unit,
) = ComposeLazyVerticalGrid(
    columns, modifier.dragScroll(state, Orientation.Vertical), state, contentPadding, verticalArrangement = verticalArrangement,
    horizontalArrangement = horizontalArrangement, content = content,
)

@Composable
fun LazyVerticalStaggeredGrid(
    columns: StaggeredGridCells, modifier: Modifier = Modifier, state: LazyStaggeredGridState = rememberLazyStaggeredGridState(),
    contentPadding: PaddingValues = PaddingValues(0.dp), verticalItemSpacing: Dp = 0.dp,
    horizontalArrangement: Arrangement.Horizontal = Arrangement.spacedBy(0.dp), content: LazyStaggeredGridScope.() -> Unit,
) = ComposeLazyVerticalStaggeredGrid(
    columns, modifier.dragScroll(state, Orientation.Vertical), state, contentPadding, verticalItemSpacing = verticalItemSpacing,
    horizontalArrangement = horizontalArrangement, content = content,
)
