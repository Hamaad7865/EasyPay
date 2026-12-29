package com.restopos.windows

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.Configuration
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import android.content.Context
import androidx.room.clearAllTables
import com.restopos.app.AppNav
import com.restopos.core.data.AutoClose
import com.restopos.core.data.Pictures
import com.restopos.core.data.PosSettings
import com.restopos.core.data.StaffRepository
import com.restopos.core.data.StaffSession
import com.restopos.core.database.TillDatabase
import com.restopos.core.network.ApiClient
import com.restopos.core.network.AuthClient
import com.restopos.core.sync.Quiet
import com.restopos.core.sync.SessionStore
import com.restopos.core.sync.SyncScheduler
import com.restopos.core.ui.LocalPictureStamps
import com.restopos.core.ui.LocalPictures
import com.restopos.core.ui.Pos
import com.restopos.core.ui.PosTheme
import com.restopos.core.ui.ScreenFit
import com.restopos.core.ui.Toaster
import com.restopos.feature.staff.ApprovalHost
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// How large the till is drawn in a window of this many dp. The screens are the Android till's; the size is
// Windows' own. A tablet is read from across a counter and is drawn at 1.2 at the least (ScreenFit); a computer
// is sat at, and at that size the owner found it "too zoomed in". So here it is laid out for 1440 x 810, not
// 1280 x 720, and drawn at 0.9 at the least, which on his laptop is a quarter smaller than on a tablet.
//
// Whatever the size, the screens keep the room they need (1067 x 600, ScreenFit): a small window, an upright
// monitor or half a screen draws them smaller for that. And a person can choose: Settings, Display, or Ctrl and
// + or -. `zoom` is that choice, 1 when nobody made one.
internal fun fit(width: Float, height: Float, zoom: Float = 1f): Float {
    val most = minOf(width / (ScreenFit.WIDTH / ScreenFit.LEAST), height / (ScreenFit.HEIGHT / ScreenFit.LEAST))
    val usual = maxOf(minOf(width / 1440f, height / 810f), 0.9f)
    return minOf(usual * zoom, most).coerceIn(0.5f, 4f)
}

// It follows the window as that is resized, moved to another monitor or turned. Dialogs are drawn at the size
// of the screen that opens them, so they follow too.
@Composable
fun Fitted(context: Context, content: @Composable () -> Unit) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val base = LocalDensity.current.density
    val scale = fit(maxWidth.value, maxHeight.value, Zoom.percent / 100f)
    CompositionLocalProvider(
        LocalDensity provides Density(base * scale, 1f),
        LocalContext provides context,
        LocalConfiguration provides Configuration((maxWidth.value / scale).toInt(), (maxHeight.value / scale).toInt()),
        content = content,
    )
}

// The theme, the pictures and the letters every screen of the till stands on.
@Composable
fun TillLook(context: Context, content: @Composable () -> Unit) {
    val session = remember { Injector.main.get<SessionStore>() }
    val pictures = remember { Injector.main.get<Pictures>() }
    val light by session.lightMode.collectAsState(initial = false)
    LaunchedEffect(light) { Pos.light = light }
    val pictured by pictures.stamps.collectAsState(initial = emptyMap())
    Fitted(context) {
        PosTheme {
            CompositionLocalProvider(LocalPictures provides pictures, LocalPictureStamps provides pictured) {
                Box(Modifier.fillMaxSize().background(Pos.Bg)) { Surface(Modifier.fillMaxSize(), color = Pos.Bg) { content() } }
            }
        }
    }
}

// The whole till (the Android till's MainActivity). After a sign-out it is
// begun again from nothing: no screen and no model of the business that left.
@Composable
fun Till(context: Context) {
    var times by remember { mutableIntStateOf(0) }
    key(times) {
        val owner = remember { object : ViewModelStoreOwner { override val viewModelStore = ViewModelStore() } }
        DisposableEffect(owner) { onDispose { owner.viewModelStore.clear() } }
        CompositionLocalProvider(LocalViewModelStoreOwner provides owner) {
            TillLook(context) {
                val staff = remember { Injector.main.get<StaffSession>() }
                val staffRepo = remember { Injector.main.get<StaffRepository>() }
                val session = remember { Injector.main.get<SessionStore>() }
                AppNav(
                    session,
                    signedIn = { staff.current.value != null },
                    pinsInUse = { session.storeId()?.let { staffRepo.pinsInUse(it).first() } ?: false },
                ) { SignOut.scope.launch { val no = SignOut.go(context); if (no != null) Toaster.say(no) else times++ } }
                // someone else's PIN, over whatever screen asked for it
                ApprovalHost()
            }
        }
    }
}

object SignOut {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    // Null once the till is signed out; else why it is refused, in words: what
    // is only on this computer (unsent changes, an open order, a count) would
    // be wiped by it.
    suspend fun go(context: Context): String? {
        val db = Injector.main.get<TillDatabase>()
        val session = Injector.main.get<SessionStore>()
        val pending = db.outbox().pendingCount()
        if (pending > 0L) return "$pending changes still to sync. Connect, then sign out."
        val refused = db.outbox().deadCount()
        if (refused > 0L) return "$refused rejected changes need a look first (Settings, Rejected changes)."
        val unpaid = db.tickets().unpaidOrderCount()
        if (unpaid > 0L) return if (PosSettings.parse(db.ops().settings()).retail)
            "$unpaid ${if (unpaid == 1L) "sale is" else "sales are"} not paid yet, on the screen or under Parked. Take payment or clear ${if (unpaid == 1L) "it" else "them"}, then sign out."
        else "$unpaid open orders are not paid yet. Take payment or void their lines (Orders), then sign out."
        if (session.storeId()?.let { db.stock().openOwnCount(it) } != null)
            return "A stock count is open on this computer. Complete it or throw it away first (Stock, Counts)."
        SyncScheduler.stop(context)
        Injector.main.get<ApiClient>().endTillKey() // the till's own key ends with the sign-out
        Injector.main.get<AuthClient>().signOut() // best effort on the server, always clears locally
        session.clear()
        db.clearAllTables()
        Injector.main.get<StaffSession>().signOut()
        return null
    }
}

// Someone is at the till: a click, a touch, a key, a scan, or its window coming
// to the front (the Android till's MainActivity.used says why it matters).
object AtTheTill {
    private var seen: Long? = null
    private var noted: Long? = null
    fun used(context: Context) {
        val now = System.currentTimeMillis()
        if (Quiet.back(now, seen)) SyncScheduler.pullNow(context)
        Injector.main.get<AutoClose>().touched(now)
        seen = now
        if (Quiet.notes(now, noted)) {
            noted = now
            SignOut.scope.launch { Injector.main.get<SessionStore>().setLastUse(now) }
        }
    }
}
