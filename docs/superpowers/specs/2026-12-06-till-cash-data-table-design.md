# Till cash movements as a data table

2026-12-06. Asked for by the owner on a till's Cash tab (`/backoffice/pos/<till>?tab=cash`): "the inflows and the outflows here I
need to scroll a lot, can we use the Data Table from easyui.site here? ... more compact and meaningful, and add more features."
Features chosen by the owner: search, sort, paging; method chips with subtotals; select rows and see their total. Not chosen:
one merged table with All/In/Out tabs, so Inflows and Outflows stay two tables.

## What is built
- `web/app/backoffice/eu/data-table.tsx` (client, after EasyUI's Data Table, in `eu.css` under `eu-dt`): a search box (every
  word must be in the row), a click on a heading sorts (first press, second press the other way, third takes the sort off), chips
  for each way of paying with its sum (All, Cash, Card...; they follow the search), 10/25/50 rows a page under a sticky header
  inside a scroll area of at most 520 px, rows to tick (shift-click for a run, "tick this page" in the heading) and a bar that
  slides in saying how many are selected and what they add up to. The heading's badge shows the total of what is shown and "of"
  the whole when narrowed. Compact rows. On a phone `phone-tables.tsx` draws it as cards, as for every table.
- `web/lib/data-table.ts` (pure, `data-table.test.mjs`): the rules above.
- `pos/[till]/cash.tsx`: Inflows and Outflows use it; a receipt number in Inflows links to the Receipts page (`?q=`). The
  "latest 500 of N" note stays: the table works on the rows the server sent.
- No migration, no server change, no new library.

## Checked
Rules by `node web/lib/data-table.test.mjs`. The component in a throwaway page with 83 fixture rows (search, chip, sort both
ways, shift-click range, page and size, dark look). Not seen: the real Cash tab (it is behind sign-in), the phone cards, the light look.
