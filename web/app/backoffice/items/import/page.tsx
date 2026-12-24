import Link from "next/link";
import { isLimited, onlyFor } from "@/lib/tenant";
import { ask } from "@/lib/db";
import { PageHead } from "../../ui";
import { importCatalog } from "./actions";
import { type Branch, pickedOf } from "@/lib/branch";
import { BranchPicker } from "../../branch-picker";
import { Importer } from "./importer";

// A shop's catalog from a spreadsheet. The work is the database's
// (catalog_import, migration 0071): this page reads the file in the browser
// (an Excel workbook or a CSV), has its columns said, shows what a run would
// do, and then asks for it.
export default async function ImportPage() {
  const ctx = await onlyFor("retail");
  // a file sets products and prices, which every branch shares
  if (isLimited(ctx)) {
    return (
      <div>
        <PageHead title="Import products"><Link href="/backoffice/items" className="btn btn-quiet">Back to products</Link></PageHead>
        <p className="note warn">Every branch shares the products and their prices, so a file is imported by someone who works at every branch. Your own branch&apos;s stock is changed under Stock on hand, or by receiving a delivery.</p>
      </div>
    );
  }
  // a file writes costs, so importing is for someone who may see cost
  const costs = (await ask(`select has_perm($1, 'costs.view') as ok`, [ctx.employeeId])).rows[0]?.ok as boolean;
  // opening stock goes to the branch picked here (multi-branch)
  const all = (await ask(`select id, name, address, phone from stores where tenant_id = $1 and deleted_at is null order by created_at, id`, [ctx.tenantId])).rows as Branch[];
  const picked = await pickedOf(all);
  return (
    <div>
      <PageHead
        title="Import products"
        lede="Bring a catalog in from an Excel or a CSV file, your own or a supplier's, or change many products at once: download your products, edit the file, and import it again. A product already there is found by its name; what the file leaves empty is kept. Opening stock is only set on a line that has never moved."
      >
        <BranchPicker all={all} picked={picked?.id ?? null} />
        <Link href="/backoffice/items" className="btn btn-quiet">Back to products</Link>
      </PageHead>
      {all.length > 1 && (
        <p className="note">
          {picked
            ? `Opening stock and reorder levels in the file go to ${picked.name}, and Download your products gives ${picked.name}'s. Products and prices are the same at every branch.`
            : "Products and prices are the same at every branch. Stock and reorder levels are each branch's: Download your products gives none of them here, and a file that has them needs a branch, picked at the top."}
        </p>
      )}
      {costs ? <Importer run={importCatalog} /> : <p className="note warn">A file carries what each product costs, so importing is for someone who may see cost. Ask the owner to tick See cost and profit on your role.</p>}
    </div>
  );
}
