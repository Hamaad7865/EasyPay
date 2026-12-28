package android.net

import java.io.File
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.URI
import java.net.URLEncoder

class Uri private constructor(private val text: String) {
    override fun toString() = text
    override fun equals(other: Any?) = other is Uri && other.text == text
    override fun hashCode() = text.hashCode()
    fun file(): File? = if (text.startsWith("file:")) File(URI(text)) else null

    companion object {
        fun parse(text: String) = Uri(text)
        fun fromFile(file: File) = Uri(file.toURI().toString())
        fun encode(text: String): String = URLEncoder.encode(text, "UTF-8").replace("+", "%20")
    }
}

// Whether the computer is on a network, and by what. Virtual machines' and
// VPNs' own adapters are looked at last: the address said is the one a
// kitchen screen on the shop's Wi-Fi finds the till at.
class ConnectivityManager {
    val activeNetwork: Network? get() = Adapters.now()?.let { Network(it) }
    fun getNetworkCapabilities(n: Network): NetworkCapabilities? = NetworkCapabilities(n.on)
    fun getLinkProperties(n: Network): LinkProperties? = LinkProperties(n.on.inetAddresses.toList().map { LinkAddress(it) })
}
class Network internal constructor(internal val on: NetworkInterface)
class LinkAddress(val address: InetAddress)
class LinkProperties(val linkAddresses: List<LinkAddress>)
class NetworkCapabilities internal constructor(private val on: NetworkInterface) {
    fun hasTransport(kind: Int): Boolean {
        val name = (on.displayName + " " + on.name).lowercase()
        val wifi = "wi-fi" in name || "wireless" in name || "802.11" in name || "wlan" in name
        return when (kind) { TRANSPORT_WIFI -> wifi; TRANSPORT_ETHERNET -> !wifi; else -> false }
    }
    companion object { const val TRANSPORT_WIFI = 1; const val TRANSPORT_ETHERNET = 3; const val TRANSPORT_CELLULAR = 0 }
}

internal object Adapters {
    private val MADE_UP = listOf("virtual", "vmware", "vbox", "hyper-v", "vethernet", "docker", "wsl", "vpn", "tap-", "tunnel", "bluetooth", "loopback", "pseudo")
    private var held: NetworkInterface? = null
    private var at = 0L
    // asked every few seconds by several screens; looking takes Windows a moment
    @Synchronized fun now(): NetworkInterface? {
        if (System.currentTimeMillis() - at < 3000) return held
        held = runCatching {
            NetworkInterface.getNetworkInterfaces().toList()
                .filter { it.isUp && !it.isLoopback && it.inetAddresses.toList().any { a -> a is java.net.Inet4Address && !a.isLinkLocalAddress } }
                .minByOrNull { n -> val name = n.displayName.orEmpty().lowercase(); if (MADE_UP.any { it in name }) 1 else 0 }
        }.getOrNull()
        at = System.currentTimeMillis()
        return held
    }
}
