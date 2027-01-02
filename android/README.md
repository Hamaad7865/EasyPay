# Android — EasyPay till

Kotlin + Compose + Hilt + Room + WorkManager + Ktor (OkHttp). Min SDK 26,
compile SDK 36.

Built: sign-in, store and device setup, the menu mirrored into Room by the
pull worker, a start screen, and behind it the till as designed in the v2
handoff (`feature/main/MainShell.kt` holds every screen):

- **Top bar:** the menu key, the service screens (Tables, Quick sale,
  Takeaway, Kitchen, Bookings, Orders) with a count on the ones that have
  something waiting, the clock, and who is signed in. A dot beside the clock
  is amber while changes wait to sync and red when the till needs someone.
- **Side menu:** the service screens again, then Today's sales, Menu & stock,
  Cash drawer, Receipts, Customers and Settings; the language (English or
  French, for the till's own words); Switch staff (tap a name, enter its
  PIN); Lock the till.
- **Tables (the floor):** one tab per area of the floor plan with how many of
  its tables are taken. A table is free, seated (blue, with what it owes and
  how long it has been), waiting for its bill (amber) or reserved (violet,
  dashed, with the booking's time). Its chairs light up for the guests
  seated. Beside the plan: the orders in progress and who arrives next. Tap a
  free table and a number of guests: the order is opened there and then
  (`TicketRepository.seat`). Tap a seated one: its order, Print bill, Pay,
  Open order; with nothing ordered, Free the table, which closes the empty
  order (`ticket.cancel`). Tap a reserved one: the booking, "Guests arrived ·
  seat now", Release table.
- **Order:** laid out as the owner's approved selling board, in the till's
  own theme: the menu on the left, the order on the right (Settings, Display,
  "Order on the left" turns it round). The order is split into what the
  kitchen has and what is new, each line on a card with its options one to a
  row and what each is charged. A table's order has a covers stepper; any
  other order has its kind (Counter, Takeaway, Delivery, a tab), and a
  takeaway or delivery has the customer's name, phone and address. Tap a new
  line for minus, plus and Remove (its bin takes it off at once); tap a sent
  line for Void (the kitchen gets a VOID ticket; needs `sale.void_sent_line`
  or an approval). The menu: a search over the whole menu, the categories in
  a list down its side with their colours and how many items each holds, and
  the items as cards with their price, a tag, OPTIONS, SOLD OUT, and how many
  are on the order unsent. An item with groups of options or add-ons asks
  for them in the options sheet, whether or not one must be picked (for one
  version, 0.9.7, those that could all be left out were keys under the menu;
  the owner asked for the sheet back); press and hold any item for the sheet
  (how many, kitchen notes, all at once). In a group that takes more than
  one thing, an add-on that is picked has minus, how many and plus on it
  (three sausages on a grillade): each one counts towards the group's most,
  a most of 0 is as many as they like, and the line, the receipt and the
  kitchen say "3 × Sausage". Add-ons are charged once for the line, whatever
  the line's own quantity. Nothing is picked when the sheet opens, even in a
  group that needs one. A choice marked Alone on the add-on sheet (All among
  the sauces, None) takes the group's others off when it is picked, and is
  taken off when another is. Under the order: its total, Print
  bill (tables) or New sale, Split, Clear new; then Send, Fast (not at a
  table: the whole order paid in cash, the exact amount, without the payment
  screen) and Pay. More (discount, move to another table, change server,
  order note, customer, print the kitchen order again, cancel the order) is
  the key with three dots beside the order's name.
- **Send to kitchen** puts what the kitchen has not had on the kitchen display
  as one ticket, prints it on the printers its categories are ticked for, and
  marks it sent. A printer that does not answer does not hold the order back:
  it is on the display, the till names the printer, and the paper can be sent
  again (Settings > Printers, or More > Print the kitchen order again). An
  order on a table then goes back to the floor. An order paid without being
  sent goes to the kitchen when it is paid.
- **Split** opens the split check: the order's unpaid lines in checks side by
  side, a line moved or divided between them, one check per seat, a bill and
  a payment per check.
- **Pay:** the amount to charge, the restaurant's payment types, and for cash
  a keypad, the amount tendered, round amounts and the change. Full bill is
  one payment for what is left. Split equally takes the amount in equal
  shares, each paid its own way; the shares are kept until they add up and
  then go out as ONE receipt, with a printed copy per guest. Split check goes
  to the split check screen, and a check paid from there is a receipt of its
  own. When everything is paid: the change to give, Print (another copy),
  Email and WhatsApp (the receipt as text, handed to the tablet's own mail or
  WhatsApp app), and on to the next sale, the floor or the board.
- **Service charge:** the back office's percentage (POS settings) on orders
  served at a table, on the bill and the receipt as its own line. The server
  works the amount out from the percentage.
- **Kitchen display:** every send is a ticket: where it is for, how long it
  has waited (amber from 8 minutes, red from 15), its lines with their
  options and notes. Tap a line when it is done; Bump when the ticket is at
  the pass; Recall last brings the last one back. A station is a kitchen
  printer of the back office, so the screen and the paper agree on who cooks
  what. "All day" adds up what is still to cook.
- **Board:** every order on its way, in New, In the kitchen and Ready, with
  keys to show tables, quick sales, takeaways or deliveries only. A takeaway
  or delivery is one card: it gets a number that counts up through the day
  (A-1, D-1; counter sales are C-1) and a time it is due (POS settings,
  Takeaway time), moves to the kitchen when it is sent, to ready when its last
  kitchen ticket is bumped (or with the key on its card), and off the board
  when it is collected; one collected unpaid goes through the payment first.
  Tap the due time or a delivery's address to move the time or pick the rider.
  A table or a quick sale has a card for each send (`OrderTrack`): ready when
  that ticket is bumped, or marked ready where the kitchen only prints, and
  gone when it is served, or when its order is paid once it is ready. Bump
  sounds and says which order it was, whichever screen is open; Tables marks
  the table until its food is served. This is kept on the tablet
  (`kds_tickets.served_at`) and is not sent to the server.
- **Bookings:** today's bookings with their covers, table and notes: New
  booking, Confirm, No-show, Assign table (pick a free table on the floor),
  Seat (opens the table's order with the party's size). The back office has
  the days ahead.
- **Orders from the table** (`core/guest`, Premium, a restaurant): a guest
  scans the code on their table and orders on their phone; the page and the
  relay are `cloudflare/relay`. The till keeps one socket to the ordering
  site (`GuestLink`, `RELAY_URL`), with the key it syncs with, while the
  back office's switch is on (`PosSettings.tableOrdering`), the plan carries
  it and a day is open on this till. Over it the till publishes its menu,
  again whenever a dish, an option or a table changes, is handed each order,
  and gives the cashier's answer. An order is kept on the tablet
  (`guest_orders`, database version 15), the till chimes and says which
  table, and the phone key on the top bar (every screen; a green strip on
  Tables opens the same sheet) shows a number: red for the orders nobody has
  looked at (`GuestSeen`, kept while the app runs), then the accent for the
  ones that still wait for an answer. The sheet lists them, one line to an
  order ("Table 1 placed an order"), and a line opens that order: it is shown
  at the till's own names and prices (`GuestCheck`: the phone sends no
  price), Accept puts its lines on the table's order (seating a free table)
  and opens it for Send to kitchen, Decline asks which of three sentences
  the guest is told. An order the menu can no longer take says why and can
  only be declined. The line starts with the till's main screen, so after
  the app is started it listens once someone has signed in. The back office
  keeps its side out of sight until the release (`TABLE_ORDERING_LIVE` in
  `web/lib/plan.ts`), so until then no till has the switch on.
- **Orders:** every order opened on this tablet that is not fully paid, as a
  list to search and sort.
- **Today's sales:** this till's receipts today: net sales against the same
  hours a week ago and how they are made up; each hour beside the same hour a
  week ago, on through those still to come (tap one to read it in full);
  covers, average check and what is still open (in a shop: sales, average sale
  and what is parked); how it was paid, best sellers and, in a restaurant,
  sales by order type. It moves on by itself with the clock, past midnight
  too. Needs `shift.view_report`, or someone who has it to show them.
- **Menu & stock:** every item with its category, station, options and price,
  and a switch for sold out (`item.set_available`; needs `items.availability`
  or `items.edit`, or an approval). A sold-out item stays on the menu, greyed.
  Tapping an item's price changes what it costs (`item.set_price`; needs
  `items.edit`, or an approval): at once on this tablet, on the others when
  they sync. Orders already open keep the price each line was rung up at. The
  server writes every change of a price down (`item_price_changes`: from, to,
  when, who, who approved), and the item's page in the back office lists them.
- **Cash drawer:** the cash counted is typed on a keypad, into a field that
  starts on what the drawer should hold (`DrawerCount`, tested), with the
  difference shown, for those who may see the figures; others start on
  nothing and count blind. A restaurant can count by note and coin instead
  (Rs 2,000 to Rs 1): POS settings, Closing the day. Open drawer, Cash in, Cash out, Print X
  report, Record this count (a handover), and Close shift & print Z report:
  the sales period is closed from the count and, if chosen, the day with it.
- **Approval:** something the person signed in may not do (a refund, a void
  after the kitchen has it, opening the drawer, cash in and out, closing the
  period or the day, a discount, marking an item sold out, the figures) asks
  who approves. They tap their name and enter their own PIN; it is done in
  the cashier's name with `approved_by` on the op.
- **Start screen:** what the app opens on once the tablet is set up, and
  where Lock returns. Three states:
  - nobody has a PIN (set in the back office, under Staff): one button, Open
    register. An update never locks a restaurant out.
  - staff have PINs and nobody is clocked in: "Sales period is closed" (or
    "No one is clocked in") with Clock in/out.
  - someone is clocked in: their names as tiles. Tap yours, enter your PIN.
    If no sales period is open, someone with `shift.open_close` confirms the
    cash in the drawer and that opens it.
- **Clock in/out:** two columns, each name needs its PIN. A punch is one row,
  never changed; "clocked in" is "the last punch was in".
- **Who did it:** every outbox op carries the signed-in member of staff, and
  the server acts as them. What the server would refuse is refused on the
  till before money is recorded.
- **Receipts:** tap one to see it, print it again (the same paper: what a
  receipt printed is kept with it), refund it, or correct its payment type. A
  refund is the whole receipt or part of it: the sheet lists the lines, with
  how many of each come back, a reason and how the money goes back. The till
  works the amount out as the server does (`RefundCalc`, its figures pinned
  by tests on both sides), and a receipt can be refunded again until nothing
  of it is left. A receipt issued before version 8 of the tablet's database
  can only be refunded whole.
- **Customers:** search, add, edit; More > Customer puts one on an order.
- **Settings:** this till, notifications, reports (past periods and day
  closings), payments, printers with a test print and the print jobs, the
  display (light mode, keep the screen on), support and help.
- **Barcodes:** a scanner that behaves as a keyboard (USB, or Bluetooth
  paired as a keyboard) adds the item whose barcode it reads while the order
  screen is open. The barcode is typed or scanned on the item in the back
  office. Scanning with the tablet's camera is not built.
- **Locking:** POS settings in the back office can lock the till after so
  many minutes without a touch. It returns to the start screen with the order
  kept; the kitchen display and a payment under way do not lock.
- **Language:** the till's own words in English, French and Kreol Morisien
  (side menu). The Kreol is waiting for a native speaker to read it through.
- **What the till says about itself:** a strip under the top bar when its
  clock is five minutes or more from the server's (receipts carry the
  tablet's time), and when the server says this build is too old to sync
  (`MIN_TILL_VERSION` on the API, see `neon.ts`): it keeps selling and keeps
  its sales until it is updated. A crash is written to a small file (where in
  the program, the version, the tablet; nothing of a sale) and sent at the
  next sync; the admin area lists them under Crashes.
- **Sync and update, the small key by the clock:** a tap sends what is
  waiting, fetches what changed in the back office, and asks the server for
  a newer build of the till (`GET /health`, its `till`). Its dot is red for
  something to see to, green for an update, amber for sales still to be sent.
  A newer build is offered, downloaded while the till goes on selling, and
  handed to Android's installer when the person at the till says so; nothing
  installs by itself. A build is offered once it is released: the release
  workflow publishes `till.json` beside the APK (its `versionCode`, which
  must go up with every release, its name and the APK's address), and the
  till API on production reads the newest release's copy, within about ten
  minutes and with nothing to run (`till-release.ts`). A deploy of the API
  can name a build as well (`LATEST_TILL_VERSION`, `LATEST_TILL_NAME`,
  `TILL_APK_URL`, see `neon.ts`), which is what tablets are told while
  GitHub cannot be reached; the newer of the two is the one named.
  Android installs it over the till only if it is signed with the same key
  as the build on the tablet, and asks once to let EasyPay install updates.
- **Splitting equally** keeps the shares already taken on the tablet between
  guests, so a tablet that stops in the middle still knows what was paid.
- **Printing** is done by the tablet itself over the local network (a
  printer's IP address, port 9100) or a USB cable, in ESC/POS, for 58 mm and
  80 mm paper. It does not need the internet.

Not built yet: tips, a discount on one item (the server's payment function
only knows discounts on the whole bill), merging two orders into one,
Bluetooth printers, scanning a barcode with the camera, QR sign-in, card
terminals (a card payment is recorded by hand once the terminal has approved
it), changing an item's price on the order, fixtures on the floor plan (a
bar, the entrance), charging a hotel room, sending a receipt by e-mail or SMS
from a server.

A till only shows its own orders, kitchen tickets and receipts: the pull does
not bring other tills' tickets down. So a table that is taken on one tablet
shows as free on another, and the kitchen display shows what was sent from
the tablet it is on. The server already sends the store's open tickets;
applying them on the till, and pulling often enough for a kitchen tablet, is
the next step. Bookings, the menu and sold-out items are shared between tills.

Printing has unit tests that read the printed bytes back, but has not been
run against a real printer.

The layout is drawn for a 1280 x 720dp landscape tablet and scaled to the
screen it runs on (`MainActivity.attachBaseContext`); the app is locked to
landscape. The redesign's colours, icons and shared controls live in
`core/ui/V2.kt`; `core/ui/PosTheme.kt` gives the older screens the same
palette. The design asks for the Manrope typeface; the till uses the
tablet's own until the font file is added to `res/font`.

It has been run on a 2560 x 1600 emulator against the dev branch. The three
checks below are the first thing to do on a real tablet.

## Build

1. Android Studio (SDK 36) and JDK 17.
2. Create `android/local.properties` (gitignored):
   ```
   sdk.dir=C:/Users/<you>/AppData/Local/Android/Sdk
   functionUrl=https://br-...-api.compute.c-4.ap-southeast-1.aws.neon.tech
   authUrl=https://ep-....neonauth.c-4.ap-southeast-1.aws.neon.tech/neondb/auth
   backOfficeUrl=https://...
   ```
   `backOfficeUrl` is the back office's address (on this PC,
   `http://localhost:3000`). The sign-in screen's "Forgot password?" asks for
   a link that opens its `/reset-password` page; while the line is missing the
   screen does not offer it.
   The URLs are `NEON_FUNCTION_API_BASE_URL` and `NEON_AUTH_BASE_URL` from the
   root `.env.local`. They become `BuildConfig` fields; a trailing slash is
   fine. Use the dev branch values unless you mean to point a build at
   production.
   `relayUrl` is the ordering site a till listens to for orders from the
   tables. Left out, it is `https://order.easypaypos.com`; to try it against
   the relay running on this PC, see `cloudflare/relay/README.md`.
3. `cd android && ./gradlew :app:assembleDebug`
   The APK lands in `app/build/outputs/apk/debug/`.
4. `./gradlew :app:testDebugUnitTest` checks that the till's totals match the
   figures the server stores for the same sales.

### The build for a restaurant's tablets

A debug build is for the emulator: anyone with a USB cable can read its
database (`adb run-as`). Tablets in a restaurant get the release build.

1. Make the signing key once, and keep the file and its passwords somewhere
   safe: every later version must be signed with the same key, or the tablets
   will refuse the update.
   ```
   keytool -genkeypair -v -keystore C:/keys/restopos.jks -alias restopos -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Say where it is in `android/local.properties`, and put the production
   `functionUrl` and `authUrl` there:
   ```
   keystoreFile=C:/keys/restopos.jks
   keystorePassword=...
   keyAlias=restopos
   keyPassword=...
   ```
3. Raise `versionCode` (and `versionName`) in `app/build.gradle.kts` for every
   build that goes out, then `./gradlew :app:assembleRelease`. The APK lands
   in `app/build/outputs/apk/release/`.

## Check on a device (Phase 1 exit)

1. Web: edit an item price, save.
2. Tablet: sign in with the owner email, pick the store, give the device a
   code that no other till in the store uses, seed the demo menu if empty. The
   pull runs on start; the grid updates within seconds.
3. Airplane mode on, force-stop, reopen: the app opens straight on the menu
   (a set-up tablet does not ask for sign-in again) and the menu still shows.

## How sync and sign-in behave

- **Pull:** pages until `has_more` is false, each page and its cursor in one
  Room transaction. Network errors retry with backoff; a rewritten table on
  the server (the `epochs` map changes) clears the mirror and pulls from 0.
- **When a till syncs:** when it opens, after each sale it sends, at the key
  by the clock, and every 15 minutes while someone is at it (a touch, a key
  or a scan in the last half hour) or while something is waiting to go up.
  Left alone it stops asking, and the first touch after that syncs at once.
  The reason is cost: the database is paid for by the hour it is awake and
  sleeps five minutes after the last thing said to it, so a tablet asking for
  news all night kept it awake for nothing (`core/sync/Quiet.kt`). The back
  office's Tills page therefore says when a till last synced and does not
  call a silent one a fault.
- **Session:** the auth cookies are stored on the device, and the API token is
  refreshed from them shortly before it expires or when a call returns 401.
  If the session itself is gone, the worker stops and the next sign-in resumes.
- **Push:** outbox rows go up in order, 50 at a time. `applied` removes the
  row, `rejected` moves it to the dead-letter state with the server's code,
  `retry` leaves it queued. A push that ends on a server error is tried again
  with a growing pause, and every sync sends what is still waiting: while
  anything is, the till goes on syncing every 15 minutes, in use or not. A line carries the price and modifier prices this
  till charged, and a discount carries the amount it took off, so the server
  stores the receipt as printed.
- **Set-up:** a till is set up with a login that may set up tills (the
  owner's, a manager's: `settings.device`). The server refuses another login
  there with a sentence the set-up screen shows. It takes a till's word for
  who rang something up, and who approved it, from such a login alone.
- **What the roles do not allow:** a refund, or a bill with a discount, that
  the server finds nobody was allowed to give (the roles changed, or someone
  was switched off, while the till was offline) is stored as the till recorded
  it and flagged for the back office's Receipts page; it is not rejected. The
  money had already moved (migration 0082).
- **Receipt numbers:** the sequence is kept on the device row and only moves
  forward; a pull never lowers it.
- **Sign-out:** refused while unsynced changes are in the outbox; otherwise it
  clears the session and the local database, online or not.
