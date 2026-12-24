# Many branches

Asked 2026-12-23: a shop with about twenty branches wants to join, each "should have their own stock, own manager
etc", and EasyPay should be "the best software for many branches". The multi-branch work of October
(`2026-10-27-multi-branch-design.md`) gave each branch its stock, tills and reports. It left every back office login
seeing every branch, a transfer landing the moment it was sent, and pages laid out for two or three branches. This
closes those. The choices below are ours, taken without a round of questions; each is easy to change.

## 1. What there is now

One account. The products, prices, taxes, roles, customers and suppliers are shared. Stock, tills, sales, staff,
orders, deliveries and counts are the branch's. New: a login that works at some of the branches sees and changes only
those.

## 2. Branch logins (0160)

- Who is limited: somebody whose "Works at" (Staff) names some of the branches and not all. A role that may do
  everything (`*`, the owner), nobody's branch, or every branch: not limited. `employee_branches(emp)` says it: null is
  every branch. There is no new setting to keep right.
- **This changes existing accounts.** A manager who has a back office login and is put at one branch of several saw
  every branch until now, and sees their own from now on.
- Reading: `app.read_branches` is set in a transaction that only reads, and restrictive policies keep the other
  branches' rows out. A page that forgot to filter shows less, never more.
- Writing: `app.write_branches` is set in a transaction that writes, and triggers refuse another branch's row
  (`other-branch`) or anything the company shares (`company-only`). It is an error and not a policy, since a policy
  would leave the row out in silence. The two are never set together: the stock engine has to read every branch to keep
  a product's total right.
- Both are set by `web/lib/db.ts` from the login. A till's sync sets neither and works as before. The API gives a
  login only its own branches to set a till up at.
- Products and prices can be seen and not changed. Customers, deposits, accounts and credit notes are read whole: a
  balance is the sum of every branch's bills.
- Staff: a branch's manager adds staff at their branch, resets PINs and changes roles, for people who work inside
  their branches and may do no more than they may.
- Roles: a new role can start as a branch manager, or as a copy of another role.

## 3. Transfers on their way (0161)

A transfer is sent, and is then on neither shelf. The other branch receives it, line by line; what did not arrive is
written off there as lost, at its cost, and says which transfer it was. The sender can call it back until it is
received. A product's total is always the sum of its branches' levels, so stock on its way is out of it until it
arrives. A transfer made in one step is still there for somebody who works at both ends.

## 4. Requests (0161)

A branch asks another for stock (R-0001). Nothing moves. The branch asked sends it, as a transfer already filled in,
or declines and says why. A branch may see how many the others hold, and never at what cost.

## 5. Restocking (0162, `web/lib/restock-plan.ts`)

Restock branches reads every branch's reorder levels and says which branch can send what to which: the one with the
most to spare first, never taking a sender below its own level, and leaving out what is already on its way or asked
for. What no branch has goes on the reorder list for suppliers. One branch's reorder levels can be copied to others.

## 6. Branches, and setting up twenty of them

- Insights, Branches: the branches side by side: sales, stock value, what is low, what is on its way, tills not seen.
- With more than six branches, a stock table opens a line onto its branches instead of drawing a column for each.
- /admin: stores added many at once, a new login made for one store, and where any login works.
- A line of that list is a store's name, code, address and phone (0164, `web/lib/store-lines.ts`), typed with commas or
  pasted as columns from a spreadsheet. Only the name is needed. What was read of each line is shown before anything is
  added, a line that cannot be says why, and all of them are added or none. Stores that are there already are not
  changed by it: their addresses are in Company details.

## 7. Not done

- A price of its own for one branch: the till does not read `store_item_overrides`.
- Transfers and the other branches' stock on a tablet that is offline: they are asked of the server, and the till says so.
- Stock on its way has no value of its own in the stock value report.
- The branch picker says "All branches" to a login limited to several; it means all of theirs.

## 8. On the till (0163)

Shop staff live on the till, so a tablet linked to a shop with two branches or more has:

- **The other branches in Stock check.** Each size and colour says how many the other branches hold; tapped, which ones,
  with their phone number and "Ask for it". `GET /stock/branches` (`till_other_stock`) gives quantities, never costs.
- **A Transfers tab in Stock.** What is on its way here is received, line by line, and what did not arrive is written
  off as in section 3. What another branch asks is sent, or declined with a reason. The till asks, sends and calls back.
  The list is `GET /transfers` (`till_transfers`): what is open, and what was closed in the last two weeks.
- **A number on the menu key and on Stock** for what waits for someone there. It is asked for every five minutes.

Changes go through `sync_push` as `transfer.send`, `.receive`, `.cancel`, `.ask` and `.ask_close`, one at a time while the
person waits, as a delivery does. Nothing is queued: two branches change the same paper, and stock promised offline may
be gone. Each is done once however often it is sent (the id is made on the tablet). Who may is as in the back office,
or with the word of someone who may; the word is of someone who works at that branch.

The functions of 0161 are now thin names over `…_as` functions that also take that word, so both doors do the same thing.

A refusal of the two GETs is a 400: a till that is answered 403 takes its key for removed.

## 9. One supplier order for all branches (0163, `web/lib/bulk.ts`)

Purchase orders, "Order for all branches". A bulk order (`B-0001`) has a supplier and, for each product, how many each
branch gets. It is typed, or filled with what every branch is low on. Sent, it makes ordinary purchase orders, which
are received, closed and paid for as any other:

- **Delivered to each branch**: one purchase order per branch. The printed copy lists the whole, then each address with
  what goes there.
- **Delivered to one branch**: one purchase order there, for all of it. What arrives is sent on from the bulk order's
  page: a transfer to each branch. The page proposes what each is owed. When only part arrived, each gets its share, the
  receiving branch included, in whole units, and never more than is on its shelf.

Only a login that works at every branch makes, sends or cancels one. A login of the branch it is all delivered to sees it
and sends the parts on (Adjust stock). Any other branch sees only its own purchase order. It is cancelled as a whole
until something has arrived; after that, branch by branch. Two people sending the same delivery on at once: the second
is refused (`split-changed`), since the page says how many transfers it had seen.

## 10. Reports for one till, or for all of them

Beside the Branch at the top of a report there is a Till: All tills, or one. It lists the tills of the branch picked;
under All branches, every till, branch by branch. A till that was removed is still offered, after the others, when it
ever opened a day. It is drawn only where there are two tills or more to choose from.

- **Where**: Sales summary, Sales journal (and its PDF), Item or Product sales, Orders or Sales, Tax, Day closing, Time
  cards, Sales patterns, Menu or Product performance, Staff performance, Receipts by day, and the
  dashboard. Stock belongs to a branch and not to a till, so the Stock reports have none.
- **On the dashboard**: today's sales, the figures of the days picked, the latest receipts and whether the day is open
  are the till's. Open orders are on every tablet of the branch, so they stay every till's and say so; what needs
  attention, the tables and the bookings stay the branch's.
- **Side by side**: the Sales summary under All tills has a By till table. A till in it opens the same report for it.
- **Not remembered**: the till is in the page's address (`till=<id>`), not in the browser as the branch is. A report
  opened afresh is every till's, so one till's figures are never read as the shop's. The filters, the days and the links
  from one report to the next keep it.
- **Refused quietly**: a till of another branch than the one picked, of a branch the login does not work at, or of
  another account reads as All tills (`web/lib/tills.ts`).
- **On paper, in the CSV and in the PDF**: the branch and the till are named.

What a till's figures hold: the receipts made on it. A deposit or an account payment, in the Sales summary, counts at
the till that took the money. In the Sales journal money goes with the sale it paid, wherever it was paid, so that its
sections agree and the tills add up. A spell on a time card is the till's where it was clocked in. Invoices are made in
the back office, so no till has them: they are in All tills alone.

## 11. Checked by

`db/tests/many-branches.test.cjs` (twenty branches; every back office page, found on the disk, opened as one branch's
manager), `db/tests/multi-branch.test.cjs`, `db/tests/till-transfers.test.cjs` and the till's `TransferFormTest` (the same
example payloads), `db/tests/bulk-orders.test.cjs`, `web/lib/bulk.test.mjs`, `web/lib/restock-plan.test.mjs`,
`web/lib/nav.test.mjs`, `web/lib/store-lines.test.mjs`,
`db/tests/report-tills.test.cjs` and `web/lib/tills.test.mjs` (each till alone on every report, and the tills together).

To put live: apply 0160 to 0164 first, then the till API (`hello.ts`), then the web app; the till's screens come with the
next APK. An older till keeps working.
