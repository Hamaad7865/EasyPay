package com.restopos.feature.retail

import android.graphics.Paint
import com.restopos.windows.Fonts
import org.jetbrains.skia.Canvas

// the numbers on the label designer's rulers
internal fun Canvas.drawText(text: String, x: Float, y: Float, ink: Paint) {
    val p = org.jetbrains.skia.Paint().apply { color = ink.color; isAntiAlias = ink.isAntiAlias }
    drawString(text, x, y, org.jetbrains.skia.Font(Fonts.skia(400), ink.textSize), p)
}
