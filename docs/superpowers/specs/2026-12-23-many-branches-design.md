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
- /admin: stores added many at once ("Name, CODE" on each line, all or none), a new login made for one store, and
  where any login works.

## 7. Not done

- A price of its own for one branch: the till does not read `store_item_overrides`.
- Receiving a transfer on the till: it is received in the back office.
- Stock on its way has no value of its own in the stock value report.
- The branch picker says "All branches" to a login limited to several; it means all of theirs.

## 8. Checked by

`db/tests/many-branches.test.cjs` (twenty branches; every back office page, found on the disk, opened as one branch's
manager), `db/tests/multi-branch.test.cjs`, `web/lib/restock-plan.test.mjs`, `web/lib/nav.test.mjs`.

To put live: apply 0160, 0161 and 0162 before the web app, which calls their functions on every page.
