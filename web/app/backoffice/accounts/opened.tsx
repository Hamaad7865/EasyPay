import Link from "next/link";
import type { TenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { UUID } from "@/lib/action";
import { reportStart } from "@/lib/report";
import { whatsappNumber } from "@/lib/receipt-doc";
import { PaperPreview } from "../receipt-design/preview";
import { openReceipt } from "../receipts/data";
import { ReceiptPopup } from "../receipts/popup";
import { DocPeek } from "../stock-movements/doc-peek";

// A bill on the account pages (the owner, 2026-12-30): hovering its number shows the receipt beside it, pressing it
// opens the receipt over the page (?receipt=), and closing it leaves you where you were.

const PEEK = "/backoffice/reports/journal/peek";

export type Opened = { o: NonNullable<Awaited<ReturnType<typeof openReceipt>>>; tz: string };

// The receipt the address names, read as this login: one of a branch it does not work at is not there for it.
export async function readOpened(ctx: TenantContext, asked: string): Promise<Opened | null> {
  if (!UUID.test(asked)) return null;
  return readTenant(ctx, async (c) => {
    const { l, ok, s } = await reportStart(c, ctx.tenantId, ctx.employeeId);
    if (!ok) return null;
    const o = await openReceipt(c, ctx.tenantId, asked, s, l.stores, ctx.mode === "retail");
    return o ? { o, tz: l.tz } : null;
  });
}

// `mine`: this login works at the branch it is of. Another branch's is only named: it could not be opened.
export function BillLink({ id, number, base, mine }: { id: string; number: string; base: string; mine: boolean }) {
  if (!mine) return <>{number}</>;
  return (
    <DocPeek kind="receipt" id={id} href={`${base}${base.includes("?") ? "&" : "?"}receipt=${id}`} src={PEEK} label={number} className="" scroll={false}>
      {number}
    </DocPeek>
  );
}

export function InvoiceLink({ id, number, mine }: { id: string; number: string; mine: boolean }) {
  if (!mine) return <>{number}</>;
  return (
    <DocPeek kind="invoice" id={id} href={`/backoffice/invoices/${id}`} src={PEEK} label={number} className="">
      {number}
    </DocPeek>
  );
}

export function BillPopup({ asked, opened, close }: { asked: string; opened: Opened | null; close: string }) {
  if (!asked) return null;
  if (!opened) return <div className="note warn">That receipt is not there any more, or is of a branch you do not work at.</div>;
  const { o, tz } = opened;
  const longOf = new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const title = `${o.type === "refund" ? "Refund" : "Receipt"} ${o.number}`;
  return (
    <ReceiptPopup
      key={o.id}
      title={title}
      subtitle={[longOf.format(new Date(o.at)), o.store_name, o.till, o.customer?.name].filter(Boolean).join(" · ")}
      close={close}
      text={o.text}
      whatsapp={whatsappNumber(o.customer?.phone)}
      email={o.customer?.email ?? null}
      subject={title}
      foot={<Link href={`/backoffice/receipts?q=${encodeURIComponent(o.number)}`} className="btn-quiet">Open in Receipts</Link>}
    >
      <div className="rc-paper">
        <PaperPreview lines={o.paper.lines} columns={48} logo={o.paper.logo} logoAt={o.paper.logoAt} logoAlign={o.paper.logoAlign} />
        <p className="muted rc-paper-note">A copy, as the till prints one.</p>
      </div>
    </ReceiptPopup>
  );
}
