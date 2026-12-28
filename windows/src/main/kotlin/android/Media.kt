package android.media

import java.io.DataInputStream
import java.io.InputStream

// Which way up a photograph was taken, as the camera wrote it in the file (its EXIF orientation).
class ExifInterface(from: InputStream) {
    private val turn: Int = runCatching { read(DataInputStream(from.buffered())) }.getOrDefault(ORIENTATION_NORMAL)
    fun getAttributeInt(tag: String, otherwise: Int): Int = turn

    private fun read(d: DataInputStream): Int {
        if (d.readUnsignedShort() != 0xFFD8) return ORIENTATION_NORMAL
        while (true) {
            val mark = d.readUnsignedShort()
            if (mark == 0xFFDA || mark and 0xFF00 != 0xFF00) return ORIENTATION_NORMAL
            val b = ByteArray(d.readUnsignedShort() - 2).also { d.readFully(it) }
            if (mark != 0xFFE1 || b.size < 14 || String(b, 0, 4, Charsets.ISO_8859_1) != "Exif") continue
            val little = b[6].toInt() == 'I'.code
            fun two(at: Int): Int { val x = b[at].toInt() and 255; val y = b[at + 1].toInt() and 255; return if (little) y shl 8 or x else x shl 8 or y }
            fun four(at: Int): Int = if (little) two(at + 2) shl 16 or two(at) else two(at) shl 16 or two(at + 2)
            val ifd = 6 + four(10)
            for (i in 0 until two(ifd)) { val e = ifd + 2 + i * 12; if (two(e) == 0x0112) return two(e + 8) }
            return ORIENTATION_NORMAL
        }
    }

    companion object {
        const val TAG_ORIENTATION = "Orientation"
        const val ORIENTATION_NORMAL = 1
        const val ORIENTATION_ROTATE_180 = 3
        const val ORIENTATION_ROTATE_90 = 6
        const val ORIENTATION_ROTATE_270 = 8
    }
}

// The till's chimes (core/common/Chime), through the computer's own sound.
class AudioAttributes { 
    class Builder { fun setUsage(u: Int) = this; fun setContentType(t: Int) = this; fun build() = AudioAttributes() }
    companion object { const val USAGE_ALARM = 4; const val CONTENT_TYPE_SONIFICATION = 4 }
}
class AudioFormat(val rate: Int) {
    class Builder { private var rate = 44100; fun setEncoding(e: Int) = this; fun setSampleRate(r: Int) = apply { rate = r }; fun setChannelMask(m: Int) = this; fun build() = AudioFormat(rate) }
    companion object { const val ENCODING_PCM_16BIT = 2; const val CHANNEL_OUT_MONO = 4 }
}
class AudioTrack private constructor(private val rate: Int) {
    private val line: javax.sound.sampled.Clip = javax.sound.sampled.AudioSystem.getClip()
    fun write(samples: ShortArray, at: Int, count: Int) {
        val bytes = ByteArray(count * 2)
        for (i in 0 until count) { val s = samples[at + i].toInt(); bytes[i * 2] = s.toByte(); bytes[i * 2 + 1] = (s shr 8).toByte() }
        line.open(javax.sound.sampled.AudioFormat(rate.toFloat(), 16, 1, true, false), bytes, 0, bytes.size)
    }
    fun play() = line.start()
    fun release() = line.close()
    class Builder {
        private var rate = 44100
        fun setAudioAttributes(a: AudioAttributes) = this
        fun setAudioFormat(f: AudioFormat) = apply { rate = f.rate }
        fun setBufferSizeInBytes(n: Int) = this
        fun setTransferMode(m: Int) = this
        fun build() = AudioTrack(rate)
    }
    companion object { const val MODE_STATIC = 0 }
}
