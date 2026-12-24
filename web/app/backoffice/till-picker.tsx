"use client";

import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { type Till, tillName, tillsAt } from "@/lib/tills";

// what an address holds that is not the report: a receipt open over it, and what the last save said
const NOT_THE_REPORT = ["r", "receipt", "ok", "err"];

// The till a report is for (web/lib/tills.ts), beside the branch: All tills, or one of the picked branch's. Under All
// branches the tills are listed branch by branch. Drawn only when there are two or more to choose from. On paper it
// stays, as the words "Till: Counter", so a printed report says which till it was.
export function TillPicker({ all, branches, store, picked }: { all: Till[]; branches: { id: string; name: string }[]; store: string | null; picked: string | null }) {
  const path = usePathname();
  const router = useRouter();
  const [going, start] = useTransition();
  const here = tillsAt(all, store);
  if (here.length < 2) return null;
  // the branches whose tills are listed: several only under All branches
  const several = store === null && branches.length > 1;
  const option = (t: Till) => <option key={t.id} value={t.id}>{tillName(t, all)}</option>;
  const one = here.find((t) => t.id === picked);
  const at = several && one ? branches.find((b) => b.id === one.store_id)?.name : undefined;
  const name = one ? tillName(one, all) + (at ? ` at ${at}` : "") : "All tills";
  return (
    <label className="branch-pick till-pick" data-till-picker data-till={name}>
      Till
      <select
        key={picked ?? "all"}
        defaultValue={picked ?? ""}
        disabled={going}
        onChange={(e) => {
          // the rest of the address stays: the same days, the same filters
          const q = new URLSearchParams(window.location.search);
          for (const k of NOT_THE_REPORT) q.delete(k);
          if (e.target.value) q.set("till", e.target.value);
          else q.delete("till");
          const s = q.toString();
          start(() => router.push(path + (s ? "?" + s : "")));
        }}
      >
        <option value="">All tills</option>
        {several
          ? branches.map((b) => {
              const its = here.filter((t) => t.store_id === b.id);
              return its.length > 0 && <optgroup key={b.id} label={b.name}>{its.map(option)}</optgroup>;
            })
          : here.map(option)}
      </select>
    </label>
  );
}
