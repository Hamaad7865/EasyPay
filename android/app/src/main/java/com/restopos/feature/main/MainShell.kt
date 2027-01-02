package com.restopos.feature.main

import androidx.activity.compose.BackHandler
import android.content.Context
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.restopos.core.common.PinHash
import com.restopos.app.BuildConfig
import com.restopos.core.common.AppUpdate
import com.restopos.core.common.Scanner
import com.restopos.core.common.TillRelease
import com.restopos.core.sync.AppUpdater
import com.restopos.core.sync.Download
import com.restopos.core.sync.SyncScheduler
import com.restopos.core.sync.pushNow
import dagger.hilt.android.qualifiers.ApplicationContext
import com.restopos.core.data.ServiceRepository
import com.restopos.core.data.StaffMember
import com.restopos.core.data.StaffRepository
import com.restopos.core.data.StaffSession
import com.restopos.core.data.TicketRepository
import com.restopos.core.database.BookingEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.sync.SessionStore
import com.restopos.core.ui.Badge
import com.restopos.core.ui.Caps
import com.restopos.core.ui.Gap
import com.restopos.core.ui.IconKey
import com.restopos.core.ui.L
import com.restopos.core.ui.Motion
import com.restopos.core.ui.PillRow
import com.restopos.core.ui.Seg
import com.restopos.core.ui.SegOption
import com.restopos.core.ui.Sheet
import com.restopos.core.ui.SheetHead
import com.restopos.core.ui.T
import com.restopos.core.ui.ToastHost
import com.restopos.core.ui.Toaster
import com.restopos.core.ui.V
import com.restopos.core.ui.VBtn
import com.restopos.core.ui.VI
import com.restopos.core.ui.VIcon
import com.restopos.core.ui.Wordmark
import com.restopos.core.ui.press
import com.restopos.core.ui.quietTap
import com.restopos.feature.board.BoardScreen
import com.restopos.feature.board.BoardViewModel
import com.restopos.feature.bookings.BookingsScreen
import com.restopos.feature.bookings.BookingsViewModel
import com.restopos.feature.cash.CashScreen
import com.restopos.feature.cash.CashViewModel
import com.restopos.feature.customers.CustomersScreen
import com.restopos.feature.floor.FloorScreen
import com.restopos.feature.floor.FloorViewModel
import com.restopos.feature.floor.GuestOrders
import com.restopos.feature.floor.PHONE
import com.restopos.feature.kds.KdsScreen
import com.restopos.feature.kds.KdsViewModel
import com.restopos.feature.menu.MenuStockScreen
import com.restopos.feature.menu.MenuViewModel
import com.restopos.feature.more.MoreViewModel
import com.restopos.feature.order.OrderScreen
import com.restopos.feature.order.OrderViewModel
import com.restopos.feature.orders.OrdersScreen
import com.restopos.feature.pay.PayScreen
import com.restopos.feature.pay.PayViewModel
import com.restopos.feature.receipts.ReceiptsScreen
import com.restopos.feature.receipts.ReceiptsViewModel
import com.restopos.feature.retail.LabelsScreen
import com.restopos.feature.retail.LabelsViewModel
import com.restopos.feature.retail.ProductsScreen
import com.restopos.feature.retail.ProductsViewModel
import com.restopos.feature.retail.RetailSellScreen
import com.restopos.feature.retail.RetailViewModel
import com.restopos.feature.retail.StockCheckScreen
import com.restopos.feature.retail.StockCheckViewModel
import com.restopos.feature.settings.SettingsScreen
import com.restopos.feature.split.SplitScreen
import com.restopos.feature.staff.PinCheck
import com.restopos.feature.staff.PinPad
import com.restopos.feature.today.TodayScreen
import com.restopos.feature.today.TodayViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import javax.inject.Inject

// Every screen of the till. Order, Pay and Split belong to whichever order is
// open; the rest are places. Sell and Products are a shop's: its sell screen
// in place of tables and orders, its products and stock in place of the menu.
enum class Screen { Floor, Order, Pay, Split, Takeaway, Kitchen, Bookings, Orders, Today, Menu, Cash, Receipts, Customers, Settings, Sell, Products, StockCheck, Labels, Stock, Reports, Promotions, Deposits, Accounts, CreditNotes }

// what only a restaurant has, and what only a shop has
private val RESTAURANT_ONLY = setOf(Screen.Floor, Screen.Order, Screen.Takeaway, Screen.Kitchen, Screen.Bookings, Screen.Orders, Screen.Menu)
private val SHOP_ONLY = setOf(Screen.Sell, Screen.Products, Screen.StockCheck, Screen.Labels, Screen.Stock, Screen.Promotions, Screen.Deposits, Screen.Accounts, Screen.CreditNotes)
// what only a restaurant on the premium tier has (server 0085): the kitchen
// display and bookings. Another plan keeps Send to kitchen and its printers.
private val PREMIUM_ONLY = setOf(Screen.Kitchen, Screen.Bookings)

// The numbers on the keys. `takeaway` is the takeaways and deliveries taken
// and not yet sent to the kitchen (red); `ready` the ones the kitchen has
// finished, waiting to be handed over (green, beside it on the same key).
data class Badges(val takeaway: Int = 0, val kitchen: Int = 0, val bookings: Int = 0, val ready: Int = 0)

// A newer build of the till: none, offered, being fetched, or here and ready to install.
sealed interface Update {
    val release: TillRelease?
    data object None : Update { override val release: TillRelease? = null }
    data class Offered(override val release: TillRelease) : Update
    data class Fetching(override val release: TillRelease) : Update
    data class Ready(override val release: TillRelease, val apk: android.net.Uri) : Update
}

// Behind the top bar and the side menu: which screen is open, who is signed
// in, what is waiting (the counts on the nav keys), and whether the till is
// in step with the server.
@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class ShellViewModel @Inject constructor(
    private val db: TillDatabase,
    private val session: SessionStore,
    private val staff: StaffSession,
    private val staffRepo: StaffRepository,
    private val tickets: TicketRepository,
    private val service: ServiceRepository,
    private val api: com.restopos.core.network.ApiClient,
    private val updater: AppUpdater,
    private val kitchen: com.restopos.core.data.Kitchen,
    private val screens: com.restopos.core.kitchen.ScreenLink,
    private val displays: com.restopos.core.display.DisplayLink,
    private val poles: com.restopos.core.display.PoleDisplay,
    private val guests: com.restopos.core.guest.GuestLink,
    private val guestBook: com.restopos.core.guest.GuestBook,
    private val requests: com.restopos.core.data.TillRequests,
    private val dueReminders: com.restopos.core.data.DueReminders,
    private val mraLogin: com.restopos.core.mra.MraLogin,
    private val mraSender: com.restopos.core.mra.MraSender,
    private val sell: com.restopos.core.data.SellCheck,
    private val transfers: com.restopos.core.data.Transfers,
    @ApplicationContext private val context: Context,
) : ViewModel() {
    val screen = MutableStateFlow(Screen.Floor)
    // what holds the till back from selling now, for the strip (SellGate)
    val blocked: StateFlow<com.restopos.core.data.Blocked?> = sell.blocked

    // Clock in from the strip, after Look only: as at the start screen, then
    // on to open the day when it is not open and they may (then(true)).
    fun clockIn(then: (Boolean) -> Unit) = viewModelScope.launch {
        val who = staff.current.value ?: return@launch
        staffRepo.punch(who, "in").onFailure { Toaster.say(it.message); return@launch }
        staff.signIn(who.copy(clockedInAt = System.currentTimeMillis()), lookOnly = false)
        val device = session.deviceId()
        val open = device != null && db.staff().openShift(device) != null
        then(!open && who.can("shift.open_close"))
    }

    // A day this till closed by itself, said once to whoever comes in next (AutoClose).
    fun autoClosed(say: (String) -> Unit) = viewModelScope.launch {
        session.autoClosed()?.let { session.setAutoClosed(null); say(it) }
    }
    // what this till did because the back office asked (the day closed, cash
    // written down), said once to whoever is at it or next comes to it
    val asked: StateFlow<String?> = requests.said
    fun askedShown() = requests.heard()
    // the orders for later the till rang for, shown across the top until OK
    val dueBanners: StateFlow<List<com.restopos.core.data.DueBanner>> = dueReminders.banners
    fun dueOk(ticketId: String) = dueReminders.dismiss(ticketId)
    // The business is a shop (the back office's settings say so): the till
    // shows the sell screen. Null for the moment it takes to read the
    // settings this tablet holds, so a shop's till never opens on a floor
    // plan first; a till that has never synced is taken for a restaurant.
    val retail: StateFlow<Boolean?> = db.ops().settingsFlow().map<String?, Boolean?> { com.restopos.core.data.PosSettings.parse(it).retail }
        .stateIn(viewModelScope, SharingStarted.Eagerly, null)
    // The restaurant's plan carries the kitchen display and bookings. For the
    // moment it takes to read the settings it does not, so another plan's
    // till never shows the two keys first: the server refuses what those
    // screens send for it. Settings that name no plan are as before
    // (PosSettings.premium).
    val premium: StateFlow<Boolean> = db.ops().settingsFlow().map { com.restopos.core.data.PosSettings.parse(it).premium }
        .stateIn(viewModelScope, SharingStarted.Eagerly, false)
    // What the strip under the top bar says of the MRA (a Premium MRA client's
    // till): a refused login, no login, a request the MRA refuses, a sale to
    // check that holds the rest back, invoices waiting over an hour. Asked
    // again every minute, for the hour.
    val mraSay: StateFlow<com.restopos.core.mra.MraBanner.Say?> = kotlinx.coroutines.flow.combine(
        db.ops().settingsFlow().map { com.restopos.core.data.PosSettings.parse(it).mra },
        mraLogin.state,
        kotlinx.coroutines.flow.combine(mraSender.problem, mraSender.environment) { p, e -> p to e },
        db.mra().counts(),
        kotlinx.coroutines.flow.flow { while (true) { emit(System.currentTimeMillis()); kotlinx.coroutines.delay(60_000) } },
    ) { mode, login, said, counts, now ->
        com.restopos.core.mra.MraBanner.say(
            mode == "training" || mode == "live", login.username != null, login.refused, said.first, counts, now,
            testAtMra = com.restopos.core.mra.MraBanner.testAtMra(mode, said.second),
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)
    init {
        // a screen the other kind of business has gives way to this one's own
        viewModelScope.launch {
            retail.collect { shop ->
                if (shop == true && screen.value in RESTAURANT_ONLY) screen.value = Screen.Sell
                if (shop == false && screen.value in SHOP_ONLY) screen.value = Screen.Floor
            }
        }
        // and a premium screen gives way when the plan no longer carries it
        viewModelScope.launch {
            premium.collect { has -> if (!has && screen.value in PREMIUM_ONLY) screen.value = Screen.Floor }
        }
        // Kitchen tickets from days gone by are cleared when the till starts,
        // not only when the Kitchen screen is opened: a restaurant that does
        // not have that screen would keep them for good.
        viewModelScope.launch { kitchen.prune() }
        // The kitchen screens are asked from the moment the till is up, and
        // for as long as it runs: an order waiting for a screen that was off
        // goes to it when it is back, whichever screen of the till is open.
        screens.start()
        // and the customer displays facing this till, the same way
        displays.start()
        // and a pole display plugged into it by USB, when one is switched on
        poles.start()
        // The line to the ordering site, where guests order from their tables:
        // up from the moment the till is, whichever screen is open, and only
        // listening when the settings and an open day say this till should.
        guests.start()
        // The kitchen has finished an order (Bump, on a kitchen screen or on
        // this till's own Kitchen screen): it is marked ready, the till makes
        // a sound (Kitchen), says which one here, whichever screen is open,
        // and the Board key counts it as ready. The owner: "for takeaway,
        // when bumping it should appear n + 1 in the takeaway with a sound",
        // "marked as ready".
        viewModelScope.launch { kitchen.ready.collect { Toaster.say(it) } }
    }
    // Ordering from the table (core/guest), on the top bar whichever screen is
    // open. The owner: "there should be a phone small icon on the top right
    // corner", with a number on it for the orders nobody has looked at, a
    // list under it and Accept or Decline in each. The key is there where the
    // restaurant's plan carries table ordering and the back office's switch
    // is on (and for as long as an order still waits, whatever they say).
    val ordering: StateFlow<Boolean> = db.ops().settingsFlow().map { com.restopos.core.data.PosSettings.parse(it).let { s -> s.premium && !s.retail && s.tableOrdering } }
        .stateIn(viewModelScope, SharingStarted.Eagerly, false)
    val guestOrders: StateFlow<List<com.restopos.core.guest.GuestShown>> = guestBook.waiting().stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    val guestCount: StateFlow<com.restopos.core.guest.GuestCount> = guestBook.count().stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), com.restopos.core.guest.GuestCount())
    val guestLine: StateFlow<com.restopos.core.guest.GuestState> = guests.state
    fun guestsLooked(ids: List<String>) = guestBook.looked(ids)

    val clockAhead: StateFlow<Long?> = api.clockAhead
    val updateRequired: StateFlow<Boolean> = api.updateRequired
    // POS settings, Security: minutes without a touch before the till locks; 0 is never
    val lockMinutes: StateFlow<Int> = db.ops().settingsFlow().map { com.restopos.core.data.PosSettings.parse(it).lockMinutes }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), 0)
    // a booking waiting to be given a table on the floor plan
    val assigning = MutableStateFlow<BookingEntity?>(null)
    val user: StateFlow<StaffMember?> = staff.current
    private val store = flow { emit(session.storeId()) }

    val badges: StateFlow<Badges> = store.flatMapLatest { s ->
        if (s == null) emptyFlow()
        else combine(db.service().board(s), db.service().kdsLines(), service.bookingsToday(s), service.sends(s)) { board, kitchen, bookings, sends ->
            Badges(
                board.count { it.stage == "new" }, kitchen.mapNotNull { it.kds_id }.distinct().size, bookings.count { it.status == "confirmed" || it.status == "pending" },
                // marked ready by the kitchen (or on the board) and not handed over yet
                ready = board.count { it.stage == "ready" } + sends.count { it.ready },
            )
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), Badges())

    // What waits for someone in this shop from the other branches: a box to receive, or a branch to answer. A shop
    // with one branch never asks; one with more asks as the till opens and every five minutes, and says nothing when
    // there is no connection: the count is then as it was.
    val fromBranches: StateFlow<Int> = combine(transfers.board, store) { b, s -> com.restopos.core.data.TransferForm.waiting(b, s) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), 0)
    init { viewModelScope.launch { transfers.many.collectLatest { many -> while (many) { transfers.load(); delay(5 * 60_000L) } } } }

    // who can take over the till from the side menu: everyone with a PIN
    val team: StateFlow<List<StaffMember>> = store.flatMapLatest { s -> if (s == null) emptyFlow() else staffRepo.staff(s).map { list -> list.filter { it.hasPin } } }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    // The tablet works on its own (the offline plan): it does not sync, so
    // nothing here speaks of a sign-in that is wanted or of changes waiting.
    private val alone = db.ops().settingsFlow().map { com.restopos.core.data.PosSettings.parse(it).alone }
    // the sheets say where a saved change goes by this (core/data/Journey)
    init { viewModelScope.launch { alone.collect { com.restopos.core.data.Journey.alone = it } } }
    val needsSignIn: StateFlow<Boolean> = combine(session.needsSignIn, alone) { wanted, a -> wanted && !a }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)
    val pending: StateFlow<Long> = combine(db.outbox().pendingCountFlow(), alone) { n, a -> if (a) 0L else n }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), 0)
    val rejected: StateFlow<Long> = db.outbox().deadCountFlow().stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), 0)
    // set up before its business sold for real: what is rung up is for trying (core/data/GoLive)
    val settingUp: StateFlow<Boolean> = com.restopos.core.data.settingUpFlow(db, session).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)
    val lang: StateFlow<String> = session.lang.stateIn(viewModelScope, SharingStarted.Eagerly, "en")
    // a shop's scan mode: the scanner's keys are taken below the screen (see Scanner)
    val scanMode: StateFlow<Boolean> = session.scanMode.stateIn(viewModelScope, SharingStarted.Eagerly, false)
    // the scanners added on this tablet: their keys are scans with or without scan mode
    val scanners: StateFlow<Set<String>> = session.scanners.map { list -> list.map { it.key }.toSet() }.stateIn(viewModelScope, SharingStarted.Eagerly, emptySet())

    fun go(to: Screen) {
        if (to in PREMIUM_ONLY && !premium.value) return
        if (to != Screen.Floor) assigning.value = null
        screen.value = to
    }

    // Quick sale: the counter order that is open comes back; otherwise a new one starts.
    fun quick(then: () -> Unit = {}) = viewModelScope.launch {
        val types = db.catalog().diningOptions()
        val open = tickets.activeTicket()
        val kind = open?.dining_option_id?.let { id -> types.firstOrNull { it.id == id }?.kind } ?: if (open?.table_id != null) "dine" else "counter"
        if (open == null || kind != "counter") {
            tickets.startOrder(tickets.counterTypeId())
        }
        screen.value = Screen.Order
        then()
    }

    val editing: StateFlow<com.restopos.core.data.EditNote?> = tickets.edit.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    fun assign(b: BookingEntity) { assigning.value = b; screen.value = Screen.Floor }

    fun setLang(code: String) = viewModelScope.launch { session.setLang(code) }

    // ---- the key by the clock: sync now, and look for a newer build of the till ----
    val update = MutableStateFlow<Update>(Update.None)
    val refreshing = MutableStateFlow(false)
    // the sheet that offers the update, its download, its install
    val updateSheet = MutableStateFlow(false)

    // What the server names as the newest build, when it is newer than this
    // one. Null when the server could not be asked.
    private suspend fun look(): Update? = runCatching { AppUpdate.newer(BuildConfig.VERSION_CODE, api.latestTill()) }.fold(
        { r ->
            val now = update.value
            // a download under way, or done, for this same build is left as it is
            if (r == null) Update.None else if (now.release?.version == r.version && now !is Update.Offered) now else Update.Offered(r)
        },
        { null },
    )?.also { update.value = it }

    // When the till opens: without a word. The key shows a dot when there is a newer build.
    fun lookForUpdate() = viewModelScope.launch { look() }

    // The key was tapped: what is waiting here is sent, what changed in the
    // back office is fetched, and the server is asked for a newer build.
    fun refresh() = viewModelScope.launch {
        if (refreshing.value) return@launch
        refreshing.value = true
        val onItsOwn = alone.first()
        val signedOut = !onItsOwn && session.needsSignIn.first()
        if (!signedOut && !onItsOwn) { pushNow(context); SyncScheduler.pullNow(context) }
        val found = look()
        delay(600) // long enough for the key to be seen turning
        refreshing.value = false
        when {
            found != null && found !is Update.None -> updateSheet.value = true
            // A tablet that works on its own syncs nothing, but it is offered every new build of the till like
            // any other: what this key found is said. It used to say only that the tablet works on its own,
            // whatever was found, which read as "no updates here".
            onItsOwn && found == null -> Toaster.say("EasyPay could not be reached to look for a newer version. Check the tablet's internet, then tap again. This tablet works on its own, so selling goes on as always.")
            onItsOwn -> Toaster.say("This till is up to date (EasyPay ${BuildConfig.VERSION_NAME}). A newer version shows here when there is one. Everything else is kept on this tablet: it works on its own.")
            signedOut -> Toaster.say("This tablet has to be signed in again before it can sync.")
            found == null -> Toaster.say("The back office could not be reached. Sales are kept on this tablet and sent when it can be.")
            else -> Toaster.say("Syncing with the back office. This till is up to date (EasyPay ${BuildConfig.VERSION_NAME}).")
        }
    }

    // The update is fetched while the till goes on selling; the sheet and the key say when it is here.
    fun fetchUpdate() {
        val r = update.value.release ?: return
        if (update.value is Update.Fetching || update.value is Update.Ready) return
        if (!updater.start(r.version, r.url)) {
            Toaster.say("This tablet would not start the download. The till goes on working as it is.")
            return
        }
        update.value = Update.Fetching(r)
        viewModelScope.launch {
            while (true) {
                delay(1000)
                when (val d = updater.poll()) {
                    is Download.Ready -> { update.value = Update.Ready(r, d.apk); updateSheet.value = true; return@launch }
                    Download.Failed, Download.None -> {
                        update.value = Update.Offered(r)
                        Toaster.say("The update could not be downloaded. Check the connection and try again.")
                        return@launch
                    }
                    Download.Running -> Unit
                }
            }
        }
    }

    // Android's own installer takes over. The first time, the tablet asks to
    // let EasyPay install updates: its switch opens, and the key is tapped again.
    fun installUpdate() {
        val ready = update.value as? Update.Ready ?: return
        updateSheet.value = false
        runCatching {
            if (updater.canInstall()) context.startActivity(updater.installIntent(ready.apk))
            else {
                context.startActivity(updater.allowIntent())
                Toaster.say("Allow EasyPay to install updates, come back, and tap the update key again.")
            }
        }.onFailure { Toaster.say("This tablet would not open its installer: ${it.message}") }
    }

    // The hash takes a moment by design; keep it off the main thread. Wrong
    // PINs lock that name for a minute, as on the start screen.
    suspend fun checkPin(member: StaffMember, pin: String): PinCheck {
        val id = member.employee.id
        staff.lockedFor(id).takeIf { it > 0 }?.let { return PinCheck.Locked((it + 999) / 1000) }
        val ok = withContext(Dispatchers.Default) { PinHash.matches(pin, member.employee.pin_hash) }
        return if (ok) { staff.rightPin(id); PinCheck.Ok }
        else {
            staff.wrongPin(id)
            staff.lockedFor(id).takeIf { it > 0 }?.let { PinCheck.Locked((it + 999) / 1000) } ?: PinCheck.Wrong
        }
    }

    fun switchTo(member: StaffMember) {
        staff.signIn(member)
        Toaster.say("Signed in as ${member.employee.name}")
    }
}

private class Nav(val screen: Screen, val icon: String, val label: () -> String)

private val SERVICE = listOf(
    Nav(Screen.Floor, VI.Floor) { L.tables }, Nav(Screen.Order, VI.Bolt) { L.quick }, Nav(Screen.Takeaway, VI.Bag) { L.board },
    Nav(Screen.Kitchen, VI.Screen) { L.kitchen }, Nav(Screen.Bookings, VI.Calendar) { L.bookings }, Nav(Screen.Orders, VI.Orders) { L.orders },
    Nav(Screen.Receipts, VI.Receipt) { L.receipts },
)
// the service screens a restaurant's plan gives it
private fun service(premium: Boolean) = if (premium) SERVICE else SERVICE.filter { it.screen !in PREMIUM_ONLY }
private val BACK = listOf(
    Nav(Screen.Today, VI.Bars) { L.today }, Nav(Screen.Reports, VI.Note) { "Reports" }, Nav(Screen.Menu, VI.List) { L.menuStock }, Nav(Screen.Cash, VI.Cash) { L.cashDrawer },
    Nav(Screen.Customers, VI.People) { L.customers }, Nav(Screen.Settings, VI.Gear) { L.settings },
)
// A shop's till, after the approved "Sell" board: Sell, Receipts, Customers,
// Products & stock, Today, More. More is the settings screen, which has the
// printers and the tablet's own switches; the cash drawer, with opening and
// closing the day, is in the side menu.
private val SHOP = listOf(
    Nav(Screen.Sell, VI.Bolt) { L.sell }, Nav(Screen.Receipts, VI.Receipt) { L.receipts }, Nav(Screen.Customers, VI.People) { L.customers },
    Nav(Screen.Products, VI.List) { L.productsStock }, Nav(Screen.Today, VI.Bars) { L.todayShort }, Nav(Screen.Settings, VI.More) { L.more },
)
// Stock check is a look-up, not a place of its own along the top: it is here and under the sale's More.
// Print labels is back-room work, done now and then: here, and on a product's sheet.
// Stock is the shop's papers: suppliers, orders, deliveries, counts and the history of every movement.
private val SHOP_BACK = listOf(
    Nav(Screen.StockCheck, VI.Search) { "Stock check" }, Nav(Screen.Labels, VI.Tag) { "Print labels" }, Nav(Screen.Stock, VI.Orders) { "Stock" }, Nav(Screen.Reports, VI.Note) { "Reports" },
    Nav(Screen.Cash, VI.Cash) { L.cashDrawer },
)

// What is always on screen once someone is at the till: the top bar with the
// service screens, the open screen under it, and the side menu behind the
// menu key.
@Composable
fun MainShell(
    onSignIn: () -> Unit,
    onRejected: () -> Unit,
    onLock: () -> Unit,
    onOpenPeriod: () -> Unit,
    onSignOut: () -> Unit,
    onSetUp: () -> Unit = {},
) {
    val shell: ShellViewModel = hiltViewModel()
    val floor: FloorViewModel = hiltViewModel()
    val order: OrderViewModel = hiltViewModel()
    val sell: RetailViewModel = hiltViewModel()
    // the list of labels to print is kept while the till is open, whatever screen is on
    val labels: LabelsViewModel = hiltViewModel()
    val kind by shell.retail.collectAsState()
    val retail = kind == true
    val pay: PayViewModel = hiltViewModel()
    val more: MoreViewModel = hiltViewModel()
    // the receipts list is held here so that a receipt scanned on the sell screen can be opened on it
    val receipts: ReceiptsViewModel = hiltViewModel()
    // a restaurant's receipts, a day at a time
    val dayReceipts: com.restopos.feature.receipts.DayReceiptsViewModel = hiltViewModel()
    // the order on the register changes one that is paid: what to take or give back
    val editing by shell.editing.collectAsState()
    // a shop's deposits (0113): one for the shell, so a slip scanned on Sell opens its deposit
    val deposits: com.restopos.feature.retail.DepositsViewModel = hiltViewModel()
    val screen by shell.screen.collectAsState()
    val user by shell.user.collectAsState()
    val badges by shell.badges.collectAsState()
    val fromBranches by shell.fromBranches.collectAsState()
    val assigning by shell.assigning.collectAsState()
    val needsSignIn by shell.needsSignIn.collectAsState()
    val pending by shell.pending.collectAsState()
    val rejected by shell.rejected.collectAsState()
    val settingUp by shell.settingUp.collectAsState()
    val lang by shell.lang.collectAsState()
    val update by shell.update.collectAsState()
    val refreshing by shell.refreshing.collectAsState()
    val updateSheet by shell.updateSheet.collectAsState()
    // once, as the till opens: is there a newer build? (the key by the clock shows a dot)
    LaunchedEffect(Unit) { shell.lookForUpdate() }
    val orderUi by order.ui.collectAsState()
    // orders sent from the tables' codes: the phone key on the bar, and its sheet
    val ordering by shell.ordering.collectAsState()
    val guestOrders by shell.guestOrders.collectAsState()
    val guestCount by shell.guestCount.collectAsState()
    val guestLine by shell.guestLine.collectAsState()
    var guestSheet by remember { mutableStateOf(false) }
    var drawer by remember { mutableStateOf(false) }
    var confirmSignOut by remember { mutableStateOf(false) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { now = System.currentTimeMillis(); delay(10_000) } }
    LaunchedEffect(lang) { L.lang = lang }
    val clockAhead by shell.clockAhead.collectAsState()
    val updateRequired by shell.updateRequired.collectAsState()
    val mraSay by shell.mraSay.collectAsState()
    // Left alone for the minutes set in the back office, the till goes back to
    // its start screen, where a name and its PIN open it again. The order on
    // the register is kept. The kitchen display is read, not touched, so it
    // never locks; nor does a payment that is under way.
    val lockAfter by shell.lockMinutes.collectAsState()
    var touched by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(lockAfter, screen) {
        if (lockAfter <= 0 || screen == Screen.Kitchen || screen == Screen.Pay) return@LaunchedEffect
        touched = System.currentTimeMillis()
        while (true) {
            delay(15_000)
            if (System.currentTimeMillis() - touched >= lockAfter * 60_000L) { onLock(); break }
        }
    }
    LaunchedEffect(screen) { if (screen == Screen.Pay || screen == Screen.Split) order.open() }
    // Scan mode holds on a shop's screens that take a scanner, and nowhere
    // else: a payment, a restaurant's screens and the start screen get their
    // keys as always.
    val scanMode by shell.scanMode.collectAsState()
    val scanners by shell.scanners.collectAsState()
    SideEffect {
        Scanner.mode = scanMode
        Scanner.added = scanners
        Scanner.taking = retail && (screen == Screen.Sell || screen == Screen.Products || screen == Screen.StockCheck || screen == Screen.Receipts || screen == Screen.Labels || screen == Screen.Stock || screen == Screen.Deposits || screen == Screen.CreditNotes)
    }
    DisposableEffect(Unit) { onDispose { Scanner.taking = false } }
    // what a printer said when it could not print behind the scenes, and what Settings has to say
    LaunchedEffect(Unit) { more.load(); more.problems.collect { Toaster.say(it) } }
    val said by more.message.collectAsState()
    LaunchedEffect(said) { said?.let { Toaster.say(it); more.messageShown() } }
    val asked by shell.asked.collectAsState()
    LaunchedEffect(asked) { asked?.let { Toaster.say(it); shell.askedShown() } }
    LaunchedEffect(Unit) { shell.autoClosed { Toaster.say(it) } }
    val blocked by shell.blocked.collectAsState()

    // Quick sale was tapped with the order screen at this turn: its key is lit at once, before the sale is read
    var quickAt by remember { mutableIntStateOf(-1) }
    val go: (Screen) -> Unit = { s -> drawer = false; if (s == Screen.Order) { quickAt = orderUi.session; shell.quick { order.open() } } else shell.go(s) }
    // the keys along the top: a shop's, or a restaurant's
    val premium by shell.premium.collectAsState()
    val bar = remember(retail, premium) { if (retail) SHOP else service(premium) }
    // The key that is lit: the place, or for an order where that order lives.
    // An order screen that has only just opened still holds the order before
    // it until the new one is read, so the key that was lit stays lit until
    // then: the pill goes to its key once, never by way of the wrong one.
    val inOrder = screen == Screen.Order || screen == Screen.Pay || screen == Screen.Split
    val entered = remember(inOrder) { orderUi.session }
    val litBefore = remember { arrayOf(Screen.Floor) }
    val lit = when {
        // a shop's sale is one place: paying it is still Sell
        retail -> if (screen == Screen.Pay || screen == Screen.Split) Screen.Sell else screen
        quickAt == orderUi.session -> Screen.Order
        !inOrder -> screen
        orderUi.session == entered -> litBefore[0]
        else -> when (orderUi.kind) { "dine" -> Screen.Floor; "takeaway", "delivery" -> Screen.Takeaway; else -> Screen.Order }
    }
    SideEffect { litBefore[0] = lit }
    val cal = remember(now / 60_000) { Calendar.getInstance() }
    val date = remember(now / 3_600_000, lang) { SimpleDateFormat("EEE d MMM", if (L.fr) Locale.FRANCE else Locale.UK).format(Date(now)) }
    val serviceLine = (if (cal.get(Calendar.HOUR_OF_DAY) < 16) L.lunch else L.dinner) + " · " + date
    val home = { board: Boolean -> shell.go(if (board) Screen.Takeaway else Screen.Floor) }

    // Back never drops out to the start screen (that is Lock, in the menu):
    // it closes the menu, steps back from an order, or goes to the floor.
    BackHandler(enabled = screen != Screen.Pay) {
        when {
            drawer -> drawer = false
            retail -> if (screen != Screen.Sell) shell.go(Screen.Sell)
            screen == Screen.Order -> home(orderUi.board)
            screen == Screen.Split -> shell.go(Screen.Order)
            screen != Screen.Floor -> shell.go(Screen.Floor)
        }
    }

    // which kind of business this is, is read from the tablet in a moment: nothing is drawn for the wrong one meanwhile
    if (kind == null) { Box(Modifier.fillMaxSize().background(V.Bg)); return }
    Box(
        Modifier.fillMaxSize().background(V.Bg)
            // any finger anywhere counts as someone being at the till
            .pointerInput(Unit) { awaitPointerEventScope { while (true) { awaitPointerEvent(PointerEventPass.Initial); touched = System.currentTimeMillis() } } },
    ) {
        // Where the till is drawn larger (a 10-inch: core/ui/ScreenFit) a bar of more than four
        // keys is longer than the screen is wide. The keys are then closer set and the logo is its
        // mark without the name, so that every key is on the bar; one more than fits still scrolls.
        val tight = bar.size > 4 && LocalConfiguration.current.screenWidthDp < 1280
        // a restaurant with Premium has seven: only their words then, or the last would be out of sight
        val words = tight && bar.size > 6
        Column(Modifier.fillMaxSize()) {
            Row(
                Modifier.fillMaxWidth().height(64.dp).background(V.Header)
                    .drawBehind { drawRect(V.HeaderLine, Offset(0f, size.height - 1.dp.toPx()), Size(size.width, 1.dp.toPx())) }.padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(if (tight) 10.dp else 14.dp),
            ) {
                Box(Modifier.size(48.dp).press { drawer = true }.clip(RoundedCornerShape(12.dp)).background(V.Panel), contentAlignment = Alignment.Center) {
                    VIcon(VI.Menu, 22.dp, V.Text)
                    // Stock is in the side menu: what waits there shows on its key
                    if (retail && fromBranches > 0) Box(Modifier.align(Alignment.TopEnd)) { Badge(fromBranches, V.Red, 18.dp) }
                }
                Wordmark(name = !tight)
                // the service screens, straight on the bar: the lit one on a pill that slides to whichever is tapped
                Box(Modifier.weight(1f)) {
                    PillRow(bar.size, bar.indexOfFirst { it.screen == lit }, { go(bar[it].screen) }, scroll = rememberScrollState()) { i, onPill, m ->
                        val n = bar[i]
                        val count = when (n.screen) { Screen.Takeaway -> badges.takeaway; Screen.Kitchen -> badges.kitchen; Screen.Bookings -> badges.bookings; else -> 0 }
                        Row(m.height(42.dp).padding(horizontal = if (tight) 10.dp else 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(if (tight) 6.dp else 8.dp)) {
                            if (!words) VIcon(n.icon, 19.dp, if (onPill) V.OnText else V.Text2)
                            T(n.label(), 15.sp, 700, if (onPill) V.OnText else V.Text2)
                            if (count > 0) Badge(count, when (n.screen) { Screen.Takeaway -> V.Red; Screen.Kitchen -> V.Blue; else -> Color(0xFF6243C8) })
                            // ready to serve or hand over: one more each time the kitchen bumps an order
                            if (n.screen == Screen.Takeaway && badges.ready > 0) Badge(badges.ready, V.Ok)
                        }
                    }
                }
                // Orders from the tables' codes, on every screen: a tap lists the
                // ones that wait. The number is how many nobody has looked at
                // yet (red); once the list has been opened it is how many
                // still wait for an answer (the accent), so that one looked at
                // and left is not forgotten.
                val phoneKey = ordering || guestCount.waiting > 0
                if (phoneKey) {
                    Box {
                        Box(Modifier.size(40.dp).press { guestSheet = true }.clip(RoundedCornerShape(12.dp)).background(V.Panel), contentAlignment = Alignment.Center) {
                            VIcon(PHONE, 19.dp, if (guestCount.waiting > 0) V.Text else V.Text2)
                        }
                        if (guestCount.waiting > 0) Box(Modifier.align(Alignment.TopEnd).offset(x = 7.dp, y = (-7).dp)) {
                            if (guestCount.fresh > 0) Badge(guestCount.fresh, V.Red, 18.dp) else Badge(guestCount.waiting, V.Blue, 18.dp)
                        }
                    }
                }
                // Sync and update, one small key by the clock: a tap sends what
                // is waiting, fetches what changed in the back office and asks
                // for a newer build of the till. Its dot says what is waiting:
                // red for something to see to, the accent for an update, amber
                // for sales still to be sent.
                Box {
                    Box(Modifier.size(40.dp).press { shell.refresh() }.clip(RoundedCornerShape(12.dp)).background(V.Panel), contentAlignment = Alignment.Center) {
                        // the arrows turn only while it works: a till that sits open all day has nothing running here
                        if (refreshing) {
                            val turn = rememberInfiniteTransition(label = "sync")
                            val angle by turn.animateFloat(0f, 360f, infiniteRepeatable(tween(900, easing = LinearEasing)), label = "turn")
                            VIcon(SYNC, 19.dp, V.Text3, modifier = Modifier.rotate(angle))
                        } else VIcon(SYNC, 19.dp, V.Text2)
                    }
                    val dot = when {
                        rejected > 0 || needsSignIn -> V.Red
                        update !is Update.None -> V.Blue
                        pending > 0 -> V.Amber
                        else -> null
                    }
                    dot?.let { Box(Modifier.align(Alignment.TopEnd).size(11.dp).clip(CircleShape).background(V.Header).padding(2.dp).clip(CircleShape).background(it)) }
                }
                Column(horizontalAlignment = Alignment.End) {
                    T(SimpleDateFormat("HH:mm", Locale.US).format(Date(now)), 18.sp, 800)
                    T(date, 12.sp, 600, V.Text2)
                }
                val name = user?.employee?.name ?: "Till"
                // Where the bar is already tight (a 10-inch) the phone key takes the
                // room of the name: who is signed in is then their initial alone, so
                // the bar is no longer than it was and none of its keys is pushed off.
                // Worked out from the widths, not seen: no 10-inch was at hand.
                val initialOnly = tight && phoneKey
                Row(
                    Modifier.height(48.dp).press { drawer = true }.clip(RoundedCornerShape(24.dp)).background(V.Panel).padding(start = 6.dp, end = if (initialOnly) 6.dp else 16.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(Modifier.size(36.dp).clip(CircleShape).background(V.Blue), contentAlignment = Alignment.Center) { T(name.take(1).uppercase(), 15.sp, 800, Color.White) }
                    if (!initialOnly) T(name.substringBefore(' '), 15.sp, 700, modifier = Modifier.widthIn(max = 96.dp))
                }
            }
            SyncNotices(needsSignIn, pending, rejected, onSignIn, onRejected, clockAhead, updateRequired)
            mraSay?.let { say -> MraStrip(say) { shell.go(Screen.Settings) } }
            if (settingUp) SettingUpStrip { shell.go(Screen.Settings) }
            blocked?.let { b -> DayStrip(b, onOpenDay = onOpenPeriod, onClockIn = { shell.clockIn { open -> if (open) onOpenPeriod() } }) }
            // the payment screen has its own: it goes by how the order is being paid
            editing?.takeIf { inOrder && screen != Screen.Pay }?.let { e -> EditStrip(e.says((orderUi.totals.total - orderUi.paid).coerceAtLeast(0))) }
            // Where the till goes once a sale is paid in full: from the payment
            // screen's last card, or straight from Fast on the sell or order screen.
            val paid: (String) -> Unit = { kind ->
                when {
                    // a shop's sale is paid: the sell screen again, with an empty sale
                    retail -> { shell.go(Screen.Sell); sell.open() }
                    kind == "dine" -> { floor.pick(null); shell.go(Screen.Floor) }
                    kind == "takeaway" || kind == "delivery" -> shell.go(Screen.Takeaway)
                    else -> shell.quick { order.open() }
                }
            }
            val fast = { pay.fast(onScreen = { shell.go(Screen.Pay) }, onPaid = paid) }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (screen) {
                    Screen.Floor -> FloorScreen(floor, assigning, onAssigned = { shell.assigning.value = null }, onOrder = { shell.go(Screen.Order) }, onPay = { shell.go(Screen.Pay) }, onBookings = { shell.go(Screen.Bookings) })
                    Screen.Order -> OrderScreen(order, onBack = home, onPay = { shell.go(Screen.Pay) }, onFast = { fast() }, onSplit = { shell.go(Screen.Split) }, onSent = { shell.go(Screen.Floor) }, onGone = home)
                    Screen.Pay -> PayScreen(pay, onBack = { shell.go(if (retail) Screen.Sell else Screen.Order) }, onSplit = { shell.go(Screen.Split) }, onFinish = paid)
                    Screen.Split -> SplitScreen(onBack = { shell.go(if (retail) Screen.Sell else Screen.Order) }, onPay = { shell.go(Screen.Pay) })
                    Screen.Sell -> RetailSellScreen(
                        sell, more, onPay = { shell.go(Screen.Pay) }, onFast = { fast() }, onReceipts = { shell.go(Screen.Receipts) },
                        onReceipt = { id -> receipts.showId(id); shell.go(Screen.Receipts) }, onStock = { shell.go(Screen.StockCheck) },
                        onGift = { code -> receipts.scanned(code); shell.go(Screen.Receipts) },
                        onNote = { number -> pay.noteScanned(number); shell.go(Screen.Pay) },
                        onDeposits = { number -> deposits.query.value = ""; number?.let { deposits.openNumber(it) }; shell.go(Screen.Deposits) },
                        onAccounts = { shell.go(Screen.Accounts) }, onCredit = { shell.go(Screen.CreditNotes) },
                    )
                    Screen.Deposits -> com.restopos.feature.retail.DepositsScreen(deposits, onCollect = { shell.go(Screen.Sell) }, onBack = { shell.go(Screen.Sell) })
                    Screen.Accounts -> { val vm: com.restopos.feature.retail.AccountsViewModel = hiltViewModel(); com.restopos.feature.retail.AccountsScreen(vm, onBack = { shell.go(Screen.Sell) }) }
                    Screen.CreditNotes -> {
                        val vm: com.restopos.feature.retail.CreditNotesViewModel = hiltViewModel()
                        com.restopos.feature.retail.CreditNotesScreen(
                            vm, onBack = { shell.go(Screen.Sell) },
                            // the sale on the register: the customer goes on it, or one of their notes pays for it
                            onCustomer = { id -> sell.serve(id) { shell.go(Screen.Sell) } },
                            onUse = { n -> sell.spend(n, onSell = { shell.go(Screen.Sell) }) { number -> pay.noteScanned(number); shell.go(Screen.Pay) } },
                        )
                    }
                    Screen.Products -> { val vm: ProductsViewModel = hiltViewModel(); ProductsScreen(vm, onLabel = { item -> labels.tap(item); shell.go(Screen.Labels) }, onPromotions = { shell.go(Screen.Promotions) }) }
                    Screen.Promotions -> { val vm: com.restopos.feature.retail.PromotionsViewModel = hiltViewModel(); com.restopos.feature.retail.PromotionsScreen(vm, onBack = { shell.go(Screen.Products) }) }
                    Screen.Labels -> LabelsScreen(labels)
                    // what arrived in a delivery goes on to Print labels, as one product does from Products & stock
                    Screen.Stock -> { val vm: com.restopos.feature.stock.StockViewModel = hiltViewModel(); com.restopos.feature.stock.StockScreen(vm, date, onLabels = { rows -> labels.fill(rows); shell.go(Screen.Labels) }) }
                    Screen.StockCheck -> { val vm: StockCheckViewModel = hiltViewModel(); StockCheckScreen(vm, onBack = { shell.go(Screen.Sell) }, onAsk = { shell.go(Screen.Stock) }) }
                    Screen.Takeaway -> { val vm: BoardViewModel = hiltViewModel(); BoardScreen(vm, onOrder = { shell.go(Screen.Order) }, onPay = { shell.go(Screen.Pay) }) }
                    Screen.Kitchen -> { val vm: KdsViewModel = hiltViewModel(); KdsScreen(vm) }
                    Screen.Bookings -> { val vm: BookingsViewModel = hiltViewModel(); BookingsScreen(vm, serviceLine, onAssign = { b -> b.area?.let { floor.pickZone(it) }; shell.assign(b) }, onSeated = { shell.go(Screen.Order) }) }
                    Screen.Orders -> Box(Modifier.padding(top = 12.dp)) { OrdersScreen(onOpen = { shell.go(Screen.Order) }) }
                    Screen.Today -> { val vm: TodayViewModel = hiltViewModel(); TodayScreen(vm, if (retail) date else serviceLine, onReports = { shell.go(Screen.Reports) }) }
                    // the till's own reports, for a period: a receipt tapped in one opens where receipts are
                    Screen.Reports -> { val vm: com.restopos.feature.reports.ReportsViewModel = hiltViewModel(); com.restopos.feature.reports.ReportsScreen(vm, onReceipt = { id -> if (retail) receipts.showId(id) else dayReceipts.find(id) { receipts.showId(id) }; shell.go(Screen.Receipts) }) }
                    Screen.Menu -> { val vm: MenuViewModel = hiltViewModel(); MenuStockScreen(vm) }
                    Screen.Cash -> { val vm: CashViewModel = hiltViewModel(); CashScreen(vm, onOpenPeriod = onOpenPeriod, onClosed = onLock, onOrder = { shell.go(if (retail) Screen.Sell else Screen.Order) }) }
                    Screen.Receipts -> if (retail) Box(Modifier.padding(top = 12.dp)) { ReceiptsScreen(receipts, onExchange = { shell.go(Screen.Sell) }) }
                    // a restaurant's: a day at a time, found by the customer's number
                    else com.restopos.feature.receipts.DayReceiptsScreen(dayReceipts, receipts, onOrder = { shell.go(Screen.Order) })
                    Screen.Customers -> Box(Modifier.padding(top = 12.dp)) { CustomersScreen() }
                    Screen.Settings -> Box {
                        SettingsScreen(
                            more, lock = if (user != null) "Log out" else "Lock", onLock = onLock, onSignIn = onSignIn, onRejected = onRejected,
                            onClosePeriod = { shell.go(Screen.Cash) }, onCountDrawer = { shell.go(Screen.Cash) }, onSignOut = { confirmSignOut = true },
                            onSetUp = onSetUp,
                        )
                    }
                }
            }
        }
        SideMenu(drawer, shell, lit, badges, fromBranches, user, lang, retail, premium, onGo = go, onLock = { drawer = false; onLock() }, onClose = { drawer = false })
        DueBannerHost(shell, onOpen = { go(Screen.Takeaway) })
        ToastHost()
    }

    if (updateSheet) UpdateSheet(update, onDismiss = { shell.updateSheet.value = false }, onFetch = { shell.fetchUpdate() }, onInstall = { shell.installUpdate() })

    if (guestSheet) {
        // looked at for as long as the list is up: an order that arrives meanwhile is seen as it comes
        LaunchedEffect(guestOrders) { shell.guestsLooked(guestOrders.map { it.id }) }
        GuestOrders(
            guestOrders, now, onClose = { guestSheet = false },
            // the table's order is then the one on the register, whichever screen this was
            onAccept = { id -> guestSheet = false; floor.acceptGuest(id) { shell.go(Screen.Order); order.open() } },
            onDecline = floor::declineGuest,
            standing = when {
                guestLine.trouble != null -> guestLine.trouble
                !guestLine.wanted -> "Orders from the tables come in while a day is open on this till."
                !guestLine.connected -> "Connecting to the ordering site."
                else -> "This till is listening: an order makes a sound and shows here the moment it is placed."
            },
            // a payment works on the order that is on the register: accepting would put another there under it
            held = if (screen == Screen.Pay || screen == Screen.Split) "A payment is under way. Finish it first: accepting opens the table's order on the register." else null,
        )
    }

    if (confirmSignOut) {
        Sheet(onDismiss = { confirmSignOut = false }, width = 560.dp) {
            SheetHead(
                "Sign this tablet out?",
                if (retail) "This clears the products and the receipt list from this tablet. Sales already synced stay in the back office. It is refused while a sale is still waiting to sync or is still unpaid, parked ones included."
                else "This clears the menu and the receipt list from this tablet. Sales already synced stay in the back office. It is refused while a sale is still waiting to sync or an order is still unpaid.",
            ) { confirmSignOut = false }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                VBtn("Cancel", Modifier.weight(1f), height = 60.dp) { confirmSignOut = false }
                VBtn("Sign out", Modifier.weight(1f), V.Red, Color.White, 60.dp, weight = 800) { confirmSignOut = false; onSignOut() }
            }
        }
    }
}

// two arrows chasing each other round: sync, and look for an update
private const val SYNC = "M20 11a8 8 0 0 0 -14.900 -3M4 4v4h4M4 13a8 8 0 0 0 14.900 3M20 20v-4h-4"

// A newer build of the till: offered, then fetched while the till goes on
// selling, then handed to Android to install. Nothing installs by itself.
@Composable
private fun UpdateSheet(u: Update, onDismiss: () -> Unit, onFetch: () -> Unit, onInstall: () -> Unit) {
    val r = u.release ?: return
    Sheet(onDismiss = onDismiss, width = 540.dp) {
        when (u) {
            is Update.Ready -> {
                SheetHead("EasyPay ${r.name} is ready to install", "The till closes for a few seconds and opens again on the start screen. Open sales, and what is waiting to be sent, are kept. The first time, the tablet asks to let EasyPay install updates.", onDismiss)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    VBtn("Later", Modifier.weight(1f), height = 60.dp, onClick = onDismiss)
                    VBtn("Install now", Modifier.weight(1f), V.Blue, Color.White, 60.dp, weight = 800, onClick = onInstall)
                }
            }
            is Update.Fetching -> {
                SheetHead("Downloading EasyPay ${r.name}", "It can take a minute or two. The till can be used meanwhile: this comes back when it is ready, and the key by the clock keeps its dot.", onDismiss)
                VBtn("Carry on selling", Modifier.fillMaxWidth(), height = 60.dp, onClick = onDismiss)
            }
            else -> {
                SheetHead("EasyPay ${r.name} is available", "This till is on EasyPay ${BuildConfig.VERSION_NAME}. The new version is downloaded first, while the till goes on selling; nothing is installed until you say so.", onDismiss)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    VBtn("Later", Modifier.weight(1f), height = 60.dp, onClick = onDismiss)
                    VBtn("Download", Modifier.weight(1f), V.Blue, Color.White, 60.dp, weight = 800, onClick = onFetch)
                }
            }
        }
    }
}

// The side menu: every screen, the language, and who is at the till. It
// slides out from the left as the screen behind it dims, follows a finger
// that drags it, and goes back the way it came: let go on its way shut, or
// flicked shut, it closes; otherwise it comes back out.
@Composable
private fun SideMenu(
    open: Boolean, shell: ShellViewModel, lit: Screen, badges: Badges, fromBranches: Int, user: StaffMember?, lang: String, retail: Boolean, premium: Boolean,
    onGo: (Screen) -> Unit, onLock: () -> Unit, onClose: () -> Unit,
) {
    val wide = with(LocalDensity.current) { 340.dp.toPx() }
    val out = remember { Animatable(0f) } // how far out it is: 0 is off the screen, 1 is all the way
    val flick = remember { floatArrayOf(0f) } // the speed a finger let it go at
    LaunchedEffect(open) {
        val v = flick[0]
        flick[0] = 0f
        when {
            v != 0f -> out.animateTo(if (open) 1f else 0f, Motion.Settle, v)
            open -> out.animateTo(1f, Motion.enter())
            else -> out.animateTo(0f, Motion.exit())
        }
    }
    val gone by remember { derivedStateOf { out.value == 0f } }
    if (!open && gone) return

    val team by shell.team.collectAsState()
    var asking by remember { mutableStateOf<StaffMember?>(null) }
    val scope = rememberCoroutineScope()
    val drag = rememberDraggableState { by -> scope.launch { out.snapTo((out.value + by / wide).coerceIn(0f, 1f)) } }
    Box(
        Modifier.fillMaxSize().drawBehind { drawRect(Color.Black, alpha = 0.55f * out.value) }
            .draggable(drag, Orientation.Horizontal, enabled = open, onDragStopped = { v ->
                if (v < -900f || out.value < 0.6f) { flick[0] = v / wide; onClose() } else out.animateTo(1f, Motion.Settle, v / wide)
            })
            // once it is on its way shut, a tap goes to the screen behind it
            .then(if (open) Modifier.quietTap(onClose) else Modifier),
    ) {
        Column(
            Modifier.width(340.dp).fillMaxHeight().graphicsLayer { translationX = (out.value - 1f) * wide }.background(V.Panel)
                .drawBehind { drawRect(V.Stroke, Offset(size.width - 1.dp.toPx(), 0f), Size(1.dp.toPx(), size.height)) }
                .quietTap {}.verticalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(Modifier.padding(start = 6.dp, end = 6.dp, top = 2.dp, bottom = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                Wordmark()
                Gap()
                IconKey(VI.Close, onClick = onClose)
            }
            if (retail) {
                // a shop: the same places as along the top, and the cash drawer
                Spacer(Modifier.height(4.dp))
                (SHOP + SHOP_BACK).forEach { n -> Entry(n, lit == n.screen, if (n.screen == Screen.Stock) fromBranches else 0, V.Red) { onGo(n.screen) } }
            } else {
                Caps(L.service, modifier = Modifier.padding(start = 12.dp, top = 8.dp, bottom = 6.dp))
                service(premium).forEach { n ->
                    val count = when (n.screen) { Screen.Takeaway -> badges.takeaway; Screen.Kitchen -> badges.kitchen; Screen.Bookings -> badges.bookings; else -> 0 }
                    Entry(n, lit == n.screen, count, when (n.screen) { Screen.Takeaway -> V.Red; Screen.Kitchen -> V.Blue; else -> Color(0xFF6243C8) }, ready = if (n.screen == Screen.Takeaway) badges.ready else 0) { onGo(n.screen) }
                }
                Caps(L.backOffice, modifier = Modifier.padding(start = 12.dp, top = 16.dp, bottom = 6.dp))
                BACK.forEach { n -> Entry(n, lit == n.screen, 0, V.Red) { onGo(n.screen) } }
            }
            Caps(L.language, modifier = Modifier.padding(start = 12.dp, top = 16.dp, bottom = 8.dp))
            Seg(
                listOf(
                    SegOption("English", lang != "fr" && lang != "mfe") { shell.setLang("en") },
                    SegOption("Français", lang == "fr") { shell.setLang("fr") },
                    SegOption("Kreol", lang == "mfe") { shell.setLang("mfe") },
                ),
                Modifier.fillMaxWidth().padding(horizontal = 4.dp), V.Well, 44.dp, 12.dp, fill = true,
            )
            if (team.isNotEmpty()) {
                Caps(L.switchStaff, modifier = Modifier.padding(start = 12.dp, top = 16.dp, bottom = 6.dp))
                team.forEach { m ->
                    val me = user?.employee?.id == m.employee.id
                    Row(
                        Modifier.fillMaxWidth().height(54.dp).clip(RoundedCornerShape(12.dp)).background(if (me) V.Key else Color.Transparent)
                            .clickable { if (!me) asking = m }.padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Box(Modifier.size(34.dp).clip(CircleShape).background(V.TableFree).border(2.dp, if (me) V.Cyan else V.Stroke2, CircleShape), contentAlignment = Alignment.Center) {
                            T(m.employee.name.take(1).uppercase(), 14.sp, 800)
                        }
                        T(m.employee.name, 16.sp, 700, modifier = Modifier.weight(1f))
                        m.role?.let { T(it, 12.sp, 600, V.Text3) }
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            VBtn(L.lock, Modifier.fillMaxWidth(), icon = VI.Lock, onClick = onLock)
        }
    }
    asking?.let { m ->
        PinPad(m, check = { shell.checkPin(m, it) }, onOk = { asking = null; shell.switchTo(m); onClose() }, onDismiss = { asking = null })
    }
}

@Composable
private fun Entry(n: Nav, on: Boolean, count: Int, badge: Color, ready: Int = 0, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().height(54.dp).clip(RoundedCornerShape(12.dp)).background(if (on) V.Key else Color.Transparent).clickable(onClick = onClick).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        VIcon(n.icon, 20.dp, if (on) V.Text else V.Dim)
        T(n.label(), 16.sp, 700, if (on) V.Text else V.Dim, Modifier.weight(1f))
        if (count > 0) Badge(count, badge, 22.dp)
        if (ready > 0) Badge(ready, V.Ok, 22.dp)
    }
}

// A tablet being set up says so on every screen (core/data/GoLive): what is
// rung up on it is for trying, and goes at Go live, which the key opens.
@Composable
private fun SettingUpStrip(onGoLive: () -> Unit) {
    Row(Modifier.fillMaxWidth().background(V.AmberWash).padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        T("Setting up. What is rung up here is for trying, and goes when the business goes live.", 13.sp, 600, V.AmberText, Modifier.weight(1f), lines = 2)
        VBtn("Go live", height = 34.dp, radius = 10.dp, size = 14.sp, onClick = onGoLive)
    }
}

// What the till needs someone to know about the MRA (MraBanner), in a strip
// under the top bar: red when nothing can go, amber when it waits. Settings
// opens on a tap; MRA is in its menu.
@Composable
private fun MraStrip(say: com.restopos.core.mra.MraBanner.Say, onOpen: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().background(if (say.red) V.RedWash else V.AmberWash).padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        T(say.text, 13.sp, 600, if (say.red) V.RedText else V.AmberText, Modifier.weight(1f), lines = 2)
        VBtn("Settings", height = 38.dp, radius = 10.dp, size = 14.sp, onClick = onOpen)
    }
}

// What holds the till back from selling (SellGate): the day not open, or
// someone in to look only. The way out is on the strip; a blocked action says
// why in its own words, as any refusal does.
@Composable
private fun DayStrip(b: com.restopos.core.data.Blocked, onOpenDay: () -> Unit, onClockIn: () -> Unit) {
    Row(Modifier.fillMaxWidth().background(V.AmberWash).padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        T(b.text, 13.sp, 600, V.AmberText, Modifier.weight(1f), lines = 2)
        when (b.offer) {
            com.restopos.core.data.Offer.OpenDay -> VBtn("Open the day", height = 34.dp, radius = 10.dp, size = 14.sp, onClick = onOpenDay)
            com.restopos.core.data.Offer.ClockIn -> VBtn("Clock in", height = 34.dp, radius = 10.dp, size = 14.sp, onClick = onClockIn)
            com.restopos.core.data.Offer.None -> Unit
        }
    }
}

// An order that changes one already paid (EditNote): the one sum that changes
// hands, over the order while it is made and paid.
@Composable
internal fun EditStrip(text: String) {
    Row(Modifier.fillMaxWidth().background(V.BlueWash).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        VIcon(VI.Swap, 17.dp, V.BlueSoft)
        T(text, 14.sp, 700, V.BlueSoft, Modifier.weight(1f), lines = 2)
    }
}

// What the till needs someone to know about syncing, in a strip under the top
// bar. Selling carries on in every one of these states.
@Composable
private fun SyncNotices(needsSignIn: Boolean, pending: Long, rejected: Long, onSignIn: () -> Unit, onRejected: () -> Unit, clockAhead: Long?, updateRequired: Boolean) {
    if (updateRequired) {
        Row(Modifier.fillMaxWidth().background(V.RedWash).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            T(
                "This till is too old to sync: it must be updated. It keeps selling and keeps every sale" +
                    (if (pending > 0) " ($pending waiting)" else "") + " until then. Ask EasyPay for the new version.",
                13.sp, 600, V.RedText, Modifier.weight(1f), lines = 2,
            )
        }
    }
    // Five minutes is past any honest drift. A receipt carries the tablet's
    // time, so a clock that is hours out books sales to the wrong day.
    val off = clockAhead?.let { kotlin.math.abs(it) / 60_000 } ?: 0
    if (off >= 5) {
        val by = if (off >= 120) "${off / 60} hours" else "$off minutes"
        Row(Modifier.fillMaxWidth().background(V.RedWash).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            T(
                "This tablet's clock is $by ${if ((clockAhead ?: 0) > 0) "fast" else "slow"}. Receipts carry the tablet's time: set the date and time in the tablet's own settings (automatic date and time).",
                13.sp, 600, V.RedText, Modifier.weight(1f), lines = 2,
            )
        }
    }
    if (needsSignIn) {
        Row(Modifier.fillMaxWidth().background(V.RedWash).padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            T(
                "This tablet cannot sync: its login was signed out or switched off. " +
                    (if (pending > 0) "$pending changes are saved here. " else "Sales are saved here. ") + "Sign in with a login of this business to send them.",
                13.sp, 600, V.RedText, Modifier.weight(1f), lines = 2,
            )
            VBtn("Sign in", bg = V.Red, fg = Color.White, height = 38.dp, radius = 10.dp, size = 14.sp, onClick = onSignIn)
        }
    }
    if (rejected > 0) {
        Row(Modifier.fillMaxWidth().background(V.RedWash).padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            T("$rejected changes were refused by the server", 13.sp, 600, V.RedText, Modifier.weight(1f))
            VBtn("Review", height = 38.dp, radius = 10.dp, size = 14.sp, onClick = onRejected)
        }
    }
}
