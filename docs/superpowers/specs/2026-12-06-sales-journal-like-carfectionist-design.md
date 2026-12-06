# Sales journal, brought in line with Carfectionist's

2026-12-06. Asked for by the owner ("we will move to the sales journal next"; "Sales Journal should be exactly like
Carfectionist, look at how it made it, its features"). Reference, read only:
`C:\Projects\Carfection\apps\web\src\features\sales-journal\` (`SalesJournalView`, `PeriodPicker`, `MoreFiltersDialog`,
`params`, `periods`), its page `app/(app)/sales-journal/page.tsx` and its PDF (`app/api/sales-journal/pdf`).

Scope chosen by the owner, all of it: sale rows with a **Receipt peek**; **richer sale rows**; **Taxes with Rate and
Discount**; an own **Settled earlier bills** card and a **Deposits drawer**; the **Period + Compare bar** with
**More filters**; a **real PDF file** made by the server; the **Receipt as a pop-up** over the journal; the **phone
layout** with a pinned first column. Both business types (shop and restaurant), as today. Premium and trial only, as today.

## What exists today (`/backoffice/reports/journal`)

- `web/lib/journal.ts` (pure, tested by `journal.test.mjs`) and `web/lib/journal-db.ts` (reads). Cash basis, five sections
  that foot to the money received, the bridge to what was sold, comparison with a prior period, filters (till, person,
  product, hour from/to), invoices counted as sales on account (0159).
- Page: a form with From/To dates, Compare, Till, Rung up by, Product, hours and a Print button; three stat tiles; cards
  Sale methods, Taxes (Tax, Excl., Incl.), Payments (opens to each method's sales: number as a link to the Receipts search,
  customer, "sold <day>", amount), Categories, People. "Paid on earlier sales" and "On account" sit under the Payments total.
  Deposits are one sentence under Payments (shop only).

## The gaps, and what is built for each

### 1. Taxes: Rate and Discount
Columns become Label, Rate, Tax, Discount, Excluding tax, With tax (Carfectionist's), the total row summing each.
- Rate: the tax's percentage (`15%`; a line carrying two taxes shows both, `5% + 10%`). The label is the tax's name.
- Discount: the discount given on the lines under that tax, in the share the period's money paid (see below), shown in
  amber italics and `—` when none. It is **informational**: Excluding tax is already after the discount, so no total moves
  and every section still foots to the same money received.
- `Line` gains `discount` (the line's share of its sale's discount, which `journal-db.ts` already works out as
  `base − net` to find `net`); `buildJournal` scales and splits it with `allocate()` like the VAT, so no cent is invented.
  `TaxRow` gains `rate` (text) and `discount`.
- This reverses the 2026-10-17 note "no Discount column in Taxes": the owner now asks for the reference as it is.

### 2. Richer sale rows (the table that opens under a payment method)
Columns: ▶ · Sale · Customer · Items · Receipt · Amount (· a spare column when comparing, so amounts stay aligned).
- Sale: the number (links to the sale; below it `billed 20 Oct` in amber when the sale was made on another day, which is
  today's "sold <day>").
- Customer: the name, or "Walk-in customer".
- Items: the first item and `+N more`; a sale with more than one item opens (native `<details>`) to a row per item with
  its quantity. A sale with no lines shows `—`. (Carfectionist's Vehicle/Services become EasyPay's items; no Vehicle.)
- Receipt: the button of section 3.
- `Ref` gains `kind` (`receipt` or `invoice`) and `items` (`name`, `qty`); built in `buildJournal` from the lines it
  already holds. Lines are limited to the first 200 sales per method, as today.

### 3. Receipt peek and pop-up
- Each sale row has a **Receipt** button (an **Invoice** button for an invoice). **Hover** (long-press on touch) peeks the
  paper beside it with the number and "Click to open" under it, using the Movements peek built the same day
  (`stock-movements/doc-peek.tsx`, which gains a `src` prop so it can ask another route).
- A **click opens the receipt as a pop-up over the journal** (`ReceiptPopup`, as the Receipts page does): the paper as the
  till prints it, copy, WhatsApp, email, print, and a link "Open in Receipts" for correcting a payment or signing off. The
  address carries it (`?receipt=<id>`) beside the report's own query, so Back and a link both work; closing keeps the
  report. It is not part of the PDF. An invoice's button opens the invoice page instead (there is no invoice pop-up).
- Peek route: new `web/app/backoffice/reports/journal/peek/route.ts`, answering to whoever may see reports (the page's own
  gate: `reportStart` ok), for a `receipt` or an `invoice`, **both business types** (the Movements route is shop-only and
  needs `stock.view`). The receipt/invoice branch of the Movements route moves into one shared function
  (`web/app/backoffice/receipts/paper.ts`) that both routes call, so there is one copy.
- Prefetch like `ReceiptPrefetch`: the papers of the first sales load quietly, top of the page first.

### 4. Settled earlier bills card and Deposits drawer
- **Settled earlier bills**: "Paid on earlier sales" leaves the Payments card for **its own card** under it (shown only
  when there is some): header Bill / Amount, one drawer of the sales, a Total. Wording kept: it is **in the Payments total
  already**, shown apart so the takings and the day's sales reconcile by eye. "On account (not yet paid)" stays under the
  Payments total with a rule above it ("not in that figure"), as now.
- **Deposits / part payments** (shop only): today's sentence becomes a drawer row under Payments, "Of which deposits / part
  payments" (taken, and given back), opening to a row per deposit: its number (DEP-...), customer, what was taken or given
  back in the days, and the deposit's state. The journal does **not** count deposits in its figures (they are not a sale
  until the goods are collected, `journal-db.ts`), so the row says so ("Not in the total above: the goods were not collected
  yet") and the total does not move. `journalData` adds one plain SQL read of `deposit_payments` joined to `deposits`
  (number, customer, kind, amount) for the days; no peek (a deposit has no receipt paper), the number is text.

### 5. Period + Compare bar, More filters
Replaces the From/To form (it is the page's only form today).
- **Period** select: Custom period (a state, not an action), Today, Yesterday, Current month, Previous month, as
  `presets()` already gives; and the existing **range picker** (`eu/range.tsx`) for the days.
- **Compare** select: Do not compare, Previous period, Previous month, Previous year, **each with its dates written in the
  option** ("Previous period · 26 Jul to 27 Jul 2026"). Choosing applies at once (`router.replace`), like Period.
- **More filters** button with a count badge of the filters in force, opening a pop-up: Till, Rung up by, Product (or Item),
  Time of day (from → to), **Clear all**, **Back**, **Validate**. It applies on Validate, so several fields change in one
  trip. Under it, the reference's reminder, in EasyPay's words: "A sale is kept or dropped as a whole, so every section still
  adds up."
- The address stays the report's only state: `from`, `to`, `cmp`, `dev`, `usr`, `item`, `t0`, `t1`; unchanged, so existing
  links keep working. Parsing moves to one function used by the page and the PDF so they cannot read a link differently.
- The branch picker stays in the page head as today. The bar is hidden when printing (as the filters form is now).

### 6. A real PDF file
A **PDF file** button opens `/backoffice/reports/journal/pdf?<the same query>` (a new tab) that answers with an A4 file
(`Content-Disposition: inline`, name `sales-journal-<from>_<to>.pdf`).
- Made on the server with **pdf-lib** and its own Helvetica, the way the mail worker already makes the Z report PDF
  (`cloudflare/mail/src/pdf.js`: A4, 40 pt margins, `winAnsi()` to keep unsupported letters from failing). pdf-lib is added to
  `web/package.json` (about 200 kB gzipped; the Worker's server bundle is already 35 MB, so this is small). No headless
  browser and no external service: nothing to pay for or configure.
- Same gate as the page (reports permission, Premium/trial). The file is built from the **same `Journal` objects** by one pure
  function `journalTables(j, prior, money)` that also feeds the on-screen tables' figures where it can, so the PDF and the
  screen cannot disagree; a test holds them to each other (as Carfectionist's `sales-journal-pdf.test.ts`).
- Contents, as the reference's: business name, the days, the basis line, the three tiles, then Sale methods, Taxes (with Rate
  and Discount), Payments (with the earlier-bills and on-account lines and the deposits note), Categories, People, with the
  comparison column when `cmp` is set; a footer with the page number and when it was made. The bills under a method are not
  listed in the PDF (nor are they in the reference's PDF table; its Payments table has the method rows and notes).
- **Print** stays beside it for the browser's own paper.

### 7. Phone layout
Under 768 px each card scrolls sideways and its **first column stays pinned** at the left (sticky, with the card's background
and a thin edge) so the label stays while the figures swipe under it. The tables keep a minimum width, as the reference does
(620–880 px). CSS only (`eu.css`, scoped to the journal's cards); no change to other pages.

## Rules that hold
- **No migration, no new PL/pgSQL** (owner's rule, memory `restopos-no-new-plpgsql`). Everything is TypeScript and plain SQL
  from the app, reading tables that exist. No tablet change, no connector change.
- Cash basis and the footing invariant do not change: the new Rate, Discount, items and refs are read-outs of the same
  figures. `journal.test.mjs` keeps every existing assertion.
- Shop words on shared pages (memory `restopos-shop-words-on-shared-pages`): "sale", "product", "customer" for a shop; a
  restaurant keeps "order", "item", "guest" wording where it has it today; no kitchen/table words on a shop's page.
- The public name EasyPay only in public files; Carfectionist stays in code comments and this spec, as elsewhere in the repo.

## Not in this round
- Comparison on a bill's own row (a sale has no prior); a per-section "Prior" bill table.
- An invoice pop-up; correcting a payment from the journal (it is the Receipts page's job, one click away).
- Emailing the PDF; filing it. Companies filter (Carfectionist's is for two-company shops; EasyPay has branches, picked in the
  head as today).

## Testing and what can be run
- **Unit (`journal.test.mjs`, new cases):** Discount scaled to the paid share and footing to the lines' discount; Rate text for
  a line with two taxes; `Ref.items`/`kind` for receipts, refunds and invoices; a sale with no lines; comparison merge of rows
  that exist only in the prior period.
- **PDF test (new `journal-pdf.test.mjs`):** the tables function returns the same figures as `buildJournal` for a fixture;
  `winAnsi` keeps "Crème" and survives an unsupported character; the file starts `%PDF` and has the pages expected.
- **Params test:** the one parser reads a link the same for page and PDF; a backwards range is swapped; the badge counts
  filters as the reference does.
- **Peek route:** refuses without the reports permission, 404 for a bad kind or id (as the Movements route's tests do).
- **In a browser (dev back office, no login needed through the replay the project already uses):** Period/Compare/More
  filters, a sale row's peek and pop-up, the new cards, the phone layout at 375 px, the PDF opened and rendered to an image
  to check it by eye. If the development database is not reachable from this machine, the pages are checked against fixtures
  and **the final report says which of these were and were not run**.

## Order of work (for the plan)
1. `journal.ts`/tests: Rate, Discount, `Ref.kind`, `Ref.items`. 2. Shared paper function and the journal peek route, `src`
prop on `DocPeek`. 3. Sale rows, Taxes, Settled earlier bills card, Deposits drawer. 4. Period/Compare bar and More filters, one
parser. 5. Receipt pop-up. 6. PDF. 7. Phone CSS. 8. Check in the browser; report.
