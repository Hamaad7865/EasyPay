package android.util

object Base64 {
    const val DEFAULT = 0
    const val NO_PADDING = 1
    const val NO_WRAP = 2
    const val URL_SAFE = 8
    fun decode(text: String, flags: Int): ByteArray =
        if (flags and URL_SAFE != 0) java.util.Base64.getUrlDecoder().decode(text.trim().trimEnd('=')) else java.util.Base64.getMimeDecoder().decode(text)
    fun encodeToString(bytes: ByteArray, flags: Int): String =
        (if (flags and URL_SAFE != 0) java.util.Base64.getUrlEncoder() else java.util.Base64.getEncoder())
            .let { if (flags and NO_PADDING != 0) it.withoutPadding() else it }.encodeToString(bytes)
}

class LruCache<K, V>(private val most: Int) {
    private val held = object : LinkedHashMap<K, V>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>) = size > most
    }
    @Synchronized fun get(key: K): V? = held[key]
    @Synchronized fun put(key: K, value: V): V? = held.put(key, value)
}
