package androidx.compose.ui.platform

import android.content.Context
import androidx.compose.runtime.staticCompositionLocalOf

class Configuration(val screenWidthDp: Int, val screenHeightDp: Int)

val LocalContext = staticCompositionLocalOf<Context> { error("no Context given") }
val LocalConfiguration = staticCompositionLocalOf { Configuration(1280, 720) }
