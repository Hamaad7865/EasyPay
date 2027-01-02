# EasyPay Till for Windows

The Android till, on a Windows computer: the same screens, rules, receipts and
sync, because it is the same source. Nothing of the till is written twice. When
this is built, `../android/app/src/main/java` is copied into `build/till-src`,
a few checked edits are made, and it is compiled with Compose for desktop.

A change to the Android till is in the next build here by itself. If it touches
a line one of the edits stands on, the build stops and names it.

| Where | What |
|---|---|
| `edits/*.edit` | a change to one file of the Android till: the text there is, the text in its place |
| `edits/skip.txt` | files of the Android till that Windows has its own of |
| `edits/words.txt` | "tablet" said as "computer", and the words that differ |
| `src/main/kotlin/android`, `androidx`, `dagger`, `com/hoho` | the few parts of Android the source calls, standing on Windows |
| `src/main/kotlin/com/restopos` | Windows' own: the window, keys, printers, backup, sealed storage, second screen |

## What differs from the Android till

- No MRA e-invoicing. A business that is on the MRA is refused a payment here,
  in words, since its sale would be missing from what the MRA was told.
- The keyboard types on the number pads; Enter is Done on the amount pop-ups,
  Esc goes back, F11 fills the screen. Dragging with the mouse and its wheel scroll.
- Receipts go to a printer installed in Windows, chosen in Settings, Printers,
  as well as to network and Bluetooth ones. The drawer opens through the printer.
- The customer display is a window of its own on a second monitor.
- Backups are files, by default in Documents, EasyPay, Backups.
- A picture of a product is a file, not the camera.
- Its updates are installers for Windows, named to it apart from the tablets' APK ("Its own update").

It keeps its data in `%LOCALAPPDATA%\EasyPay Till Data`, apart from the program itself
(`EasyPay Till`), which an update empties.

## Its own update

The till asks its server (`GET /health`, `windows`) for a newer build as it opens and every hour it is open, as a
kitchen screen or a customer display too. A newer one is said in a strip under the top bar, never over a sale being
rung up or paid; nothing is fetched or installed until somebody presses it. The installer is held to its SHA-256,
then `Program.install` closes the till, lets Windows Installer work and opens the till again: the new one, or this one
as it was if Windows refused or somebody cancelled (`update.log` in the data folder says why). Sales, the sign-in and
what waits to be sent lie in the data folder, which no installer touches.

A release (`release-apk.yml`) builds the installer with production's addresses and puts it, with `windows.json`,
beside the APK. A server that is not production names none, so a test till is never moved to production.
A build is newer by the Android till's `versionCode`: a change to Windows alone needs it raised too.

To try one without touching the till on this computer, build two of another name
(`-PtryName="EasyPay Update Try" -PtryCode=900 -PtryVersion=0.9.98`, then 901 and 0.9.99, `-PfunctionUrl=` a server of
yours whose `/health` names the second), install the first, and start it with `-Deasypay.check=update` in
`JAVA_TOOL_OPTIONS`: it takes the update by itself. Remove it in Windows' Settings, Apps.

## Build

JDK 17. The endpoints come from `android/local.properties`, as for the Android till, and are never committed.

    ./gradlew run                       # from the project
    ./gradlew test                      # the Android till's own tests, and the walks through the screens
    ./gradlew packageMsi -Prelease      # the installer, in build/compose/binaries/main/msi

With no printer or scanner on the PC: `node test-printer/test-printer.cjs` is a pretend one. Add a network printer at
`127.0.0.1` in the shop's Printers, and what the till prints shows at http://localhost:9180. "Scan at the till" there
types a slip's barcode into the till run from this copy. It listens to this PC alone.

The walks draw the till into memory, tap it and photograph it into `build/shots`; nothing shows on the screen.

It is drawn smaller than on a tablet, and to fit the window (`fit` in `TillScreen.kt`; Settings, Display or Ctrl and + or - change it): small laptops, square, upright, ultrawide and 4K
screens, and half a screen. `ShapesWideTest`, `ShapesLargeTest` and `ShapesUprightTest` ring up a sale on each.
