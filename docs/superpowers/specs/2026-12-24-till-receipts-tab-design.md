# The till's Receipts tab (restaurant)

Asked for by the owner on 2026-12-24 ("another module next to orders to view
receipts ... the default filter should be the current day ... search by
customer no for that day ... viewing it, cancelling it, editing it"), and
agreed the same day from a drawing: "Build it. Everything shown; Edit refunds
or charges only the difference."

## Where it is

- A key on the restaurant's top bar, right after Orders. It leaves the side
  menu's back list, so it is there once.
- A shop's till keeps its own Receipts screen, unchanged.

## The day

- It opens on Today: everything since this till's last day closing, the same
  period its Z report will cover, because customer numbers start again at 01
  at each closing.
- Each time it is opened it is on today with nothing typed.
- The arrows go to the day before and after (one closing at a time); the
  calendar goes to a date. A date with no closing says so.

## The list

- One row per receipt (sales; what was given back shows on the sale it came
  from): customer number, order, time, total, status.
- Status: Paid; Part refunded (some money went back); Cancelled (all of it).
- Search: a number finds that customer number (5, 05, C-05), as a number: 1
  never finds 10. The customer's comes first; it also finds a table with that
  number, and a receipt number
  from three digits. Words find the order's name, table, customer or waiter.
- Filters: All, Takeaway (deliveries too), Quick sale, Table, Refunded or
  cancelled.
- No limit on how many the day shows.
- An order paid in several bills is one row with its total and "4 bills"; a tap
  opens it to them, each with its own number, total and status. (The owner,
  2026-12-29: "What if theres 2 table 8 orders wont it create confusion".)
- Two orders at one table in a day say "1st order at this table", "2nd order at
  this table". A table with one order says nothing.

## The chosen order

- Customer number, order, time, waiter, payment, lines, total, given back.
- View: the paper as it printed, and what was given back.
- Print again (marked COPY), Send (WhatsApp or e-mail, by the tablet's apps).
- Change payment, Same again (a new order with the same items at today's
  prices; what is sold out or gone is left off and named).
- Edit order and Cancel order.

## Cancel order

- A receipt that was issued is never erased. Cancelling gives back all that is
  left of it, with a reason, by the existing refund (`refund.create`).
- The kitchen is told: a VOID ticket on its printers, the lines struck through
  on kitchen screens and taken off the till's Kitchen screen. The sheet has a
  switch for it, on when the kitchen may still be making it.
- A takeaway leaves the board once nothing of its order is left.
- One order paid in several bills: the sheet says it cancels this bill only.

## Edit order

- Taking items off is a refund of those items.
- Adding items is a new order, because the first is paid: same kind, customer
  and customer number (when the number is still today's), so the kitchen gets
  only what is new and the customer pays only for it.
- Both at once: the refund is written, the drawer stays shut, and a strip on
  the order and payment screens says the difference to take or give back. The
  books hold a refund and a sale; the customer sees one difference. It is one
  difference only when both go the same way: the strip says that added items
  paid another way are taken in full and the rest given back.
- The payment screen goes by that difference (the owner: "Charge says Rs 45
  when paid the same way; the books keep refund and sale"): the amount, the
  change and the key say what is handed over, or what is given back. It opens
  on the type the refund went back in. Another type, or a bill paid in parts,
  charges the new order in full, and the last card says what to give back.
  Fast opens the payment screen on such an order. In cash, what was still in
  the drawer is recorded as part of what was given, so the change adds up.
- The takeaway board and the till's Kitchen screen show what is left of a line.
- Guests are counted on the first order only.

## Who may

- Cancel and taking items off: `sale.refund`, or someone's PIN who has it.
- Change payment: `payment.correct`. Print again: `receipts.reprint`.
- Without `receipts.view_all` a person sees the orders they opened or took the
  payment of. The day's totals show only with `payments.view`.

## Not changed

- No new server operation, table or column, and no Room migration.
- Refunding from Settings, Payments works as it did.

## Checks

- Unit tests of the rules: the day's edges, the number search, status,
  filters, who sees what, when the kitchen is told, what an edit comes to, a
  kitchen part with fewer of a line.
- On an emulator: takeaway and quick sale, search by number, cancel, edit both
  ways, same again.
