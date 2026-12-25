"use server";

import { act, Refused, uuid } from "@/lib/action";

const PATH = "/backoffice/reports/orders";

// Takes an open sale off the list, or puts it back. The sale itself is not
// touched (0165): a till that still holds it can be paid.
async function mark(f: FormData, hide: boolean) {
  await act("settings.device", PATH, async (c, ctx) => {
    const r = await c.query(
      `update tickets set hidden_at = case when $3 then now() end, hidden_by = case when $3 then $4::uuid end
        where tenant_id = $1 and id = $2 and status = 'open' and deleted_at is null`,
      [ctx.tenantId, uuid(f, "id"), hide, ctx.employeeId],
    );
    if (!r.rowCount) throw new Refused("It is not open any more. Reload the page.");
    return hide ? "Taken off the list." : "Back on the list.";
  });
}

export async function hideOpenSale(f: FormData) {
  await mark(f, true);
}

export async function showOpenSale(f: FormData) {
  await mark(f, false);
}
