package android.graphics

import java.awt.RenderingHints
import java.awt.geom.AffineTransform
import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import javax.imageio.IIOImage
import javax.imageio.ImageIO
import javax.imageio.ImageWriteParam

object Color {
    const val BLACK = 0xFF000000.toInt()
    const val WHITE = 0xFFFFFFFF.toInt()
    fun alpha(c: Int) = c ushr 24
    fun red(c: Int) = c shr 16 and 0xFF
    fun green(c: Int) = c shr 8 and 0xFF
    fun blue(c: Int) = c and 0xFF
}

class Matrix { internal var degrees = 0f; fun postRotate(by: Float): Boolean { degrees += by; return true } }

// A picture, held as Java holds one (always with 8 bits each of alpha, red, green, blue).
class Bitmap(val image: BufferedImage) {
    enum class Config { ARGB_8888 }
    enum class CompressFormat { JPEG, PNG }

    val width: Int get() = image.width
    val height: Int get() = image.height
    fun getPixel(x: Int, y: Int): Int = image.getRGB(x, y)
    fun getPixels(into: IntArray, offset: Int, stride: Int, x: Int, y: Int, w: Int, h: Int) { image.getRGB(x, y, w, h, into, offset, stride) }
    fun recycle() {}

    fun compress(as_: CompressFormat, quality: Int, to: OutputStream): Boolean {
        if (as_ == CompressFormat.PNG) return ImageIO.write(image, "png", to)
        // a JPEG has no see-through: what was, is white
        val flat = BufferedImage(width, height, BufferedImage.TYPE_INT_RGB)
        flat.createGraphics().run { color = java.awt.Color.WHITE; fillRect(0, 0, width, height); drawImage(image, 0, 0, null); dispose() }
        val writer = ImageIO.getImageWritersByFormatName("jpeg").next()
        ImageIO.createImageOutputStream(to).use { out ->
            writer.output = out
            writer.write(null, IIOImage(flat, null, null), writer.defaultWriteParam.apply { compressionMode = ImageWriteParam.MODE_EXPLICIT; compressionQuality = quality / 100f })
        }
        writer.dispose()
        return true
    }

    companion object {
        fun of(any: BufferedImage): Bitmap {
            if (any.type == BufferedImage.TYPE_INT_ARGB) return Bitmap(any)
            val b = BufferedImage(any.width, any.height, BufferedImage.TYPE_INT_ARGB)
            b.createGraphics().run { drawImage(any, 0, 0, null); dispose() }
            return Bitmap(b)
        }
        fun createBitmap(w: Int, h: Int, config: Config) = Bitmap(BufferedImage(w, h, BufferedImage.TYPE_INT_ARGB))
        fun createScaledBitmap(from: Bitmap, w: Int, h: Int, filter: Boolean): Bitmap {
            // halved until it is near, so that a large logo made small keeps its thin lines
            var src = from.image
            while (src.width / 2 >= w && src.height / 2 >= h) src = drawn(src, src.width / 2, src.height / 2)
            return Bitmap(drawn(src, w, h))
        }
        private fun drawn(src: BufferedImage, w: Int, h: Int) = BufferedImage(w, h, BufferedImage.TYPE_INT_ARGB).also { b ->
            b.createGraphics().run {
                setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR)
                drawImage(src, 0, 0, w, h, null); dispose()
            }
        }
        fun createBitmap(from: Bitmap, x: Int, y: Int, w: Int, h: Int, m: Matrix, filter: Boolean): Bitmap {
            val turns = ((m.degrees / 90f).toInt() % 4 + 4) % 4
            if (turns == 0) return from
            val out = if (turns == 2) BufferedImage(w, h, BufferedImage.TYPE_INT_ARGB) else BufferedImage(h, w, BufferedImage.TYPE_INT_ARGB)
            val t = AffineTransform()
            t.translate(out.width / 2.0, out.height / 2.0); t.quadrantRotate(turns); t.translate(-w / 2.0, -h / 2.0)
            out.createGraphics().run { drawImage(from.image, t, null); dispose() }
            return Bitmap(out)
        }
    }
}

object BitmapFactory {
    class Options { var inJustDecodeBounds = false; var outWidth = 0; var outHeight = 0; var inSampleSize = 1 }

    fun decodeByteArray(bytes: ByteArray, at: Int, length: Int): Bitmap? = decodeStream(ByteArrayInputStream(bytes, at, length), null, null)
    fun decodeFile(path: String): Bitmap? = File(path).takeIf { it.isFile }?.inputStream()?.use { decodeStream(it, null, null) }

    fun decodeStream(from: InputStream, pad: Any?, o: Options?): Bitmap? {
        ImageIO.createImageInputStream(from).use { input ->
            val reader = ImageIO.getImageReaders(input).asSequence().firstOrNull() ?: return skia(input, o)
            reader.input = input
            try {
                o?.outWidth = reader.getWidth(0); o?.outHeight = reader.getHeight(0)
                if (o?.inJustDecodeBounds == true) return null
                val by = maxOf(1, o?.inSampleSize ?: 1)
                return Bitmap.of(reader.read(0, reader.defaultReadParam.apply { setSourceSubsampling(by, by, 0, 0) }))
            } finally { reader.dispose() }
        }
    }

    // what Java does not read (a WebP from a phone or the web), the screen's own drawing library does
    private fun skia(input: javax.imageio.stream.ImageInputStream, o: Options?): Bitmap? = runCatching {
        input.seek(0)
        val out = java.io.ByteArrayOutputStream()
        val piece = ByteArray(8192)
        while (true) { val n = input.read(piece); if (n < 0) break; out.write(piece, 0, n) }
        val img = org.jetbrains.skia.Image.makeFromEncoded(out.toByteArray())
        o?.outWidth = img.width; o?.outHeight = img.height
        if (o?.inJustDecodeBounds == true) return@runCatching null
        val png = img.encodeToData(org.jetbrains.skia.EncodedImageFormat.PNG)!!.bytes
        Bitmap.of(ImageIO.read(ByteArrayInputStream(png)))
    }.getOrNull()
}

class Paint { var isAntiAlias = false; var color = 0; var textSize = 12f }
