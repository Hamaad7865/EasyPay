package com.restopos.core.print

import android.graphics.Bitmap
import android.graphics.Color
import com.restopos.windows.Fonts
import org.jetbrains.skia.Canvas
import org.jetbrains.skia.Font
import org.jetbrains.skia.FontEdging
import org.jetbrains.skia.FontHinting
import org.jetbrains.skia.Image
import org.jetbrains.skia.Paint
import org.jetbrains.skia.Rect
import org.jetbrains.skia.SamplingMode
import org.jetbrains.skia.Surface

// A label as a picture, dot for dot what the printer will print: the same
// drawing as the Android till's (its LabelPaint), with the drawing library
// the screens here are drawn with. Where things go was decided by LabelLayout.
object LabelPaint {
    // no smoothing anywhere: a printer's dot is black or it is not
    private val ink = Paint().apply { color = Color.BLACK; isAntiAlias = false }

    fun bitmap(p: LabelLayout.Placed, logo: Bitmap? = null): Bitmap {
        val w = p.width.coerceAtLeast(1); val h = p.height.coerceAtLeast(1)
        val s = Surface.makeRasterN32Premul(w, h)
        s.canvas.clear(Color.WHITE)
        draw(s.canvas, p.items, logo?.let { image(it) })
        val png = s.makeImageSnapshot().encodeToData()!!.bytes
        return Bitmap.of(javax.imageio.ImageIO.read(png.inputStream()))
    }

    private fun image(b: Bitmap): Image =
        Image.makeFromEncoded(java.io.ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray())

    private fun font(bold: Boolean, px: Float) = Font(Fonts.skia(if (bold) 700 else 400), px).apply { edging = FontEdging.ALIAS; hinting = FontHinting.NONE; isSubpixel = false }

    private fun draw(c: Canvas, items: List<LabelLayout.Item>, logo: Image?) {
        for (i in items) when (i) {
            is LabelLayout.Item.Rect -> c.drawRect(Rect.makeXYWH(i.x.toFloat(), i.y.toFloat(), i.w.toFloat(), i.h.toFloat()), ink)
            is LabelLayout.Item.Bars -> {
                var at = 0
                while (at < i.bits.size) {
                    if (!i.bits[at]) { at++; continue }
                    var end = at
                    while (end < i.bits.size && i.bits[end]) end++
                    c.drawRect(Rect.makeLTRB((i.x + at * i.module).toFloat(), i.y.toFloat(), (i.x + end * i.module).toFloat(), (i.y + i.h).toFloat()), ink)
                    at = end
                }
            }
            is LabelLayout.Item.Words -> words(c, i)
            is LabelLayout.Item.Picture -> if (logo != null && logo.width > 0 && logo.height > 0) {
                // fitted into its box, keeping its shape, in the middle of it
                val k = minOf(i.w.toFloat() / logo.width, i.h.toFloat() / logo.height)
                val w = logo.width * k; val h = logo.height * k
                val left = i.x + (i.w - w) / 2f; val top = i.y + (i.h - h) / 2f
                c.drawImageRect(logo, Rect.makeWH(logo.width.toFloat(), logo.height.toFloat()), Rect.makeXYWH(left, top, w, h), SamplingMode.LINEAR, Paint(), true)
            }
            is LabelLayout.Item.Turned -> {
                c.save()
                c.translate(i.x.toFloat(), i.y.toFloat())
                when (i.turn) {
                    90 -> { c.translate(i.w.toFloat(), 0f); c.rotate(90f) }
                    180 -> { c.translate(i.w.toFloat(), i.h.toFloat()); c.rotate(180f) }
                    270 -> { c.translate(0f, i.h.toFloat()); c.rotate(270f) }
                }
                draw(c, i.items, logo)
                c.restore()
            }
        }
    }

    private fun words(c: Canvas, i: LabelLayout.Item.Words) {
        var px = i.px.toFloat()
        var f = font(i.bold, px)
        // one line too wide for its box is drawn smaller, down to half its size, rather than cut
        if (i.lines == 1) while (px > i.px * 0.5f && f.measureTextWidth(i.text) > i.w - 2) { px -= 1f; f = font(i.bold, px) }
        val lines = broken(i.text, i.w.coerceAtLeast(1).toFloat(), i.lines.coerceAtLeast(1)) { f.measureTextWidth(it) }
        val m = f.metrics
        val each = Math.round(m.descent - m.ascent)
        var top = i.y + (i.h - each * lines.size) / 2
        for (l in lines) {
            val w = f.measureTextWidth(l)
            val x = when (i.align) { "left" -> i.x.toFloat(); "right" -> i.x + i.w - w; else -> i.x + (i.w - w) / 2f }
            c.drawString(l, x, top - m.ascent, f, ink)
            top += each
        }
    }

    // Words into lines no wider than `width`; what does not fit the last line is cut with an ellipsis.
    fun broken(text: String, width: Float, most: Int, measure: (String) -> Float): List<String> {
        val out = ArrayList<String>()
        for (part in text.split('\n')) {
            var line = ""
            for (word in part.split(' ')) {
                val more = if (line.isEmpty()) word else "$line $word"
                if (measure(more) <= width) { line = more; continue }
                if (line.isNotEmpty()) out += line
                line = word
                // a word wider than the box is broken where it must be
                while (line.length > 1 && measure(line) > width) {
                    var n = line.length - 1
                    while (n > 1 && measure(line.take(n)) > width) n--
                    out += line.take(n); line = line.drop(n)
                }
            }
            out += line
        }
        if (out.size <= most) return out
        val kept = out.take(most).toMutableList()
        // the last line that shows is as much of all that is left as there is room for
        var last = out.drop(most - 1).joinToString(" ")
        while (last.isNotEmpty() && measure("$last…") > width) last = last.dropLast(1)
        kept[most - 1] = last.trimEnd() + "…"
        return kept
    }

    // One bit a dot, a set bit black: a dot is black when the picture is darker than half way there.
    fun raster(b: Bitmap): Raster {
        val w = b.width; val h = b.height
        val widthBytes = (w + 7) / 8
        val px = IntArray(w * h)
        b.getPixels(px, 0, w, 0, 0, w, h)
        val bits = ByteArray(widthBytes * h)
        for (y in 0 until h) for (x in 0 until w) {
            val c = px[y * w + x]
            val lum = 0.299f * Color.red(c) + 0.587f * Color.green(c) + 0.114f * Color.blue(c)
            if (lum < 128f) bits[y * widthBytes + x / 8] = (bits[y * widthBytes + x / 8].toInt() or (0x80 shr (x % 8))).toByte()
        }
        return Raster(widthBytes, h, bits)
    }

    fun raster(p: LabelLayout.Placed, logo: Bitmap? = null): Raster = raster(bitmap(p, logo))
}
