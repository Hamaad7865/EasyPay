package com.restopos.windows

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle as ComposeTextStyle
import androidx.compose.ui.text.font.FontFamily as ComposeFontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.platform.Font
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.TextUnit
import org.jetbrains.skia.Data
import org.jetbrains.skia.FontMgr
import org.jetbrains.skia.Typeface

// The letters of the Android till: Roboto, and Droid Sans Mono for a receipt.
// Carried with the program, since Windows has neither.
object Fonts {
    private val roboto: ByteArray by lazy { read("fonts/Roboto-Regular.ttf") }
    private fun read(name: String) = Fonts::class.java.classLoader.getResourceAsStream(name)!!.use { it.readBytes() }

    // one file holds every weight: a face is taken from it for each the screens use
    val Roboto: ComposeFontFamily by lazy {
        ComposeFontFamily((1..9).map { n ->
            Font("roboto-${n * 100}", roboto, FontWeight(n * 100), variationSettings = FontVariation.Settings(FontVariation.weight(n * 100)))
        })
    }
    val Mono: ComposeFontFamily by lazy { ComposeFontFamily(Font("droid-sans-mono", read("fonts/DroidSansMono.ttf"))) }

    // Material's own sizes, in Roboto
    val typography: androidx.compose.material3.Typography by lazy {
        fun ComposeTextStyle.r() = copy(fontFamily = Roboto)
        androidx.compose.material3.Typography().run {
            copy(
                displayLarge.r(), displayMedium.r(), displaySmall.r(), headlineLarge.r(), headlineMedium.r(), headlineSmall.r(),
                titleLarge.r(), titleMedium.r(), titleSmall.r(), bodyLarge.r(), bodyMedium.r(), bodySmall.r(), labelLarge.r(), labelMedium.r(), labelSmall.r(),
            )
        }
    }

    private val faces = HashMap<Int, Typeface>()
    @Synchronized fun skia(weight: Int): Typeface = faces.getOrPut(weight) {
        FontMgr.default.makeFromData(Data.makeFromBytes(roboto))!!.makeClone(org.jetbrains.skia.FontVariation("wght", weight.toFloat()))
    }
}

// What the Android till's source means by these two (WindowsEdits names them in place of Compose's own).
object FontFamily { val Monospace: ComposeFontFamily get() = Fonts.Mono }

fun TextStyle(
    color: Color = Color.Unspecified, fontSize: TextUnit = TextUnit.Unspecified, fontWeight: FontWeight? = null,
    lineHeight: TextUnit = TextUnit.Unspecified, textAlign: TextAlign = TextAlign.Unspecified, letterSpacing: TextUnit = TextUnit.Unspecified,
) = ComposeTextStyle(
    color = color, fontSize = fontSize, fontWeight = fontWeight, lineHeight = lineHeight, textAlign = textAlign, letterSpacing = letterSpacing,
    fontFamily = Fonts.Roboto,
)
