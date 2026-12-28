package android.os

// The computer, where the till says what it runs on.
object Build {
    val MANUFACTURER: String get() = "Windows PC"
    val MODEL: String get() = System.getenv("COMPUTERNAME").orEmpty()
    object VERSION {
        const val SDK_INT = 35
        val RELEASE: String get() = "${System.getProperty("os.name")} ${System.getProperty("os.version")}"
    }
}

class Looper { companion object { fun getMainLooper() = Looper() } }
class Handler(looper: Looper)
