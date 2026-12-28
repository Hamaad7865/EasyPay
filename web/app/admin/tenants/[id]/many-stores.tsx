"use client";

import { useActionState, useState } from "react";
import { storeLines } from "@/lib/store-lines";
import type { TillPlatform } from "@/lib/till-platform";
import { Submit } from "../../../backoffice/busy";
import { PlatformPick } from "../../platform";

export type StoresAnswer = { error: string; platform?: TillPlatform } | null;
export type StoresAction = (was: StoresAnswer, f: FormData) => Promise<StoresAnswer>;

// Many stores at once, typed or pasted from a spreadsheet. What was read of each line is shown before anything is
// added, so an address in the wrong place is seen here and not on a receipt; a line that cannot be added says why.
// The text stays in the box when the server refuses it, and what their tills run on stays picked: a list of twenty is
// not typed twice.
export function ManyStores({ tenant, taken, addStores }: { tenant: string; taken: string[]; addStores: StoresAction }) {
  const [text, setText] = useState("");
  const [answer, add] = useActionState(addStores, null);
  const read = storeLines(text, taken);
  const bad = read.filter((s) => s.error).length;
  return (
    <details className="many-stores">
      <summary>Add many stores at once</summary>
      <form action={add}>
        <input type="hidden" name="tenant" value={tenant} />
        <label className="field">
          A store on each line: name, code, address, phone
          <textarea
            name="stores"
            rows={6}
            required
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={"Rose Hill, RH, Royal Road, Rose Hill, 464 1234\nCurepipe, CPE\nQuatre Bornes"}
          />
          <span className="help">
            Or copy those four columns from Excel or Google Sheets and paste them here. Only the name is needed. A code left out is the next free one: S2,
            S3. An address or a phone left out can be added in the back office, under Company details.
          </span>
        </label>
        <div className="field">
          Their tills run on
          <PlatformPick key={answer?.platform} label="Their tills run on" start={answer?.platform} />
        </div>
        {answer?.error && <div className="note danger" role="alert">{answer.error}</div>}
        {read.length > 0 && (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th className="num">Line</th>
                  <th>Name</th>
                  <th>Code</th>
                  <th>Address</th>
                  <th>Phone</th>
                </tr>
              </thead>
              <tbody>
                {read.map((s) => (
                  <tr key={s.line}>
                    <td className="num">{s.line}</td>
                    <td>
                      <span className="strong">{s.name}</span>
                      {s.error && <span className="sub flag">{s.error}</span>}
                    </td>
                    <td>
                      {s.code}
                      {s.given && <span className="sub">Given</span>}
                    </td>
                    <td style={{ whiteSpace: "pre-line" }}>{s.address || <span className="muted">None</span>}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{s.phone || <span className="muted">None</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="many-stores-foot">
          <Submit disabled={read.length === 0 || bad > 0}>{read.length > 1 ? `Add these ${read.length} stores` : "Add these stores"}</Submit>
          <span className="muted">
            {bad > 0 ? `${bad} ${bad === 1 ? "line has" : "lines have"} to be put right first.` : "All of them are added, or none."}
          </span>
        </div>
      </form>
    </details>
  );
}
