# Stock adjustment form, ledger with Stock after, and the document peek (shops)

2026-12-06. Asked for by the owner after Carfectionist's Products & Inventory > Inventory tab.
Scope chosen by the owner: the **shop's Movements page** (`/backoffice/stock-movements`), retail only.
Restaurants, the tablet and the Claude connector are not touched.

## What exists today

- `stock_adjust()` (0073, redefined in 0074): takes stock out or puts it back by hand; the reason decides the
  direction (`damaged expired lost internal supplier_return` out, `found` in). Taking out more than is on hand is
  refused. Its server action lives on Stock on hand (`stock/on-hand.tsx`, permission `stock.adjust`).
- Movements page: filters, a ledger, a CSV. Its Receipt column joins only `receipts`, so a sale made on an
  **invoice** (0159 writes `ref_type = 'invoice'`) shows nothing.
- No running balance is stored on `stock_movements`.

## What is built

### 1. Adjustment form above the ledger
Fields: product search (a variant is its own line), branch (the picker's branch, or a select when All branches),
a **+ / −** toggle, quantity, and a **required** reason (free text, up to 120 characters).
Quick-reason chips follow the direction and fill the reason:
- out: Damaged, Expired, Lost or stolen, Used in the shop, Returned to supplier, Correction
- in: Found, Received stock, Correction

Shown only to someone with `stock.adjust`. It posts to the same server action as Stock on hand (moved to a shared
module so both pages call it). Taking out more than is on hand is refused with the existing sentence.
A line under the form says a delivery with a cost is received under Purchase orders.

### 2. Migration 0160: `stock_adjust` takes a direction
Today only `found` can put stock in. 0160 replaces `stock_adjust` (a new migration, never an edit) with an extra
`p_direction` ('in' | 'out') and accepts the reason `adjust` in either direction, with the typed reason as the note.
The existing six reasons behave exactly as before, so Stock on hand is unchanged. An addition made this way has no
unit cost (stock_move's cost stays null): the average cost is not moved. No table changes, nothing a till pulls.

### 3. Ledger: Stock after, type badge, Document
- **Stock after**: the level of that product (and variant) at that branch right after the movement, worked out
  as the current level minus the movements that came later (window sum over the line, newest first). Nothing is
  stored, so there is no backfill and old rows are right as soon as this ships.
- **Type badge** (Sale, Transfer, Adjustment, Count, Received…) replaces the plain "What" text; the reason label stays
  as the badge's text. A movement's colour is not its sign: the Quantity column still reds a minus.
- **Document** replaces Receipt and resolves what the movement came from, as a link that opens the document:
  till receipt or refund → its receipt number (the Receipts pop-up); invoice → the INV number (the invoice page);
  transfer → its transfer; delivery → its purchase order; count → its count. A manual movement has no document;
  its reason is shown in Note.
- The CSV reads the same query and gains Document and Stock after.

### 4. The document peek (Carfection's ReceiptPeek)
The Document link peeks: hover it (long-press on a touch screen) and the paper pops out beside it without leaving the
page; **a caption under it reads "INV-0650 · Click to open"**; a click opens the document.
- Behaviour copied from Carfection: one peek at a time; once one is open the next opens with no delay; a short open
  delay (~110 ms) and close delay (~140 ms) so crossing rows does not flicker; placed beside the link and kept on
  screen; a small pop animation, off under reduced motion; Esc and moving away close it.
- Speed: slips are cached on the page once loaded, and fetched when the pointer enters the row.
- Receipts and invoices show **the paper as printed** (the same renderers as the Receipts pop-up, `PaperPreview` and
  `receipt-doc`, and the invoice's own print view). A transfer or count shows a short slip (number, branch, date,
  lines).
- A read-only route returns the slip's data for one document. It is scoped to the tenant, answers only to someone who
  may see stock and, for a receipt or invoice, the permission that page needs. Anything else is refused.

## Not built
Restaurant Stock page, the tablet, the Claude connector (`web/lib/assistant`), the per-row adjust on Stock on hand
(stays), a stored balance column.

## Tests
- db: `stock_adjust` in and out with the new reason, the floor still holding, the six old reasons unchanged, the
  permission, 120-character note.
- db: Stock after across a sale, a count, an adjustment and a transfer equals the level after each, per variant and
  per branch, and the last one equals `stock_levels`.
- db: an invoice sale's movement resolves to its INV number; a receipt's to its receipt number.
- web: the peek route refuses another tenant's document and a role without the permission; the page renders the
  form only with `stock.adjust`.
- The page checked in the browser with the demo shop (light and dark), peek included.

## Open points the plan must settle by reading code
- Which `ref_type` a count and a purchase-order delivery write (`delivery` is seen for a receive; counts are
  written with no ref by `stock_count_item` and may need the count's id carried): if a count carries none, its
  Document cell is empty and says Count in the badge. No change to the counts engine is made for this.
- The invoice paper: reuse `invoices/[id]/print` rendering inside the peek, or its issued view.
