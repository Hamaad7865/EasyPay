"use client";

import { useActionState, useState } from "react";
import { PLATFORM_WORDS, type TillPlatform } from "@/lib/till-platform";
import { Submit } from "../../../backoffice/busy";
import { ConfirmSubmit } from "../../confirm";
import { PlatformPick, PlatformTag } from "../../platform";

export type TabletCode = {
  id: string;
  hint: string;
  // what it sets up: a tablet, or a Windows computer (0166)
  platform: TillPlatform;
  store: string;
  till: string | null;
  till_code: string | null;
  state: "waiting" | "used" | "ended";
  made_at: string;
  used_at: string | null;
  ended_at: string | null;
};
// What making a code answers: the code itself, once, and what it is for. It
// comes back in the answer to the form and is kept in this page only: never
// in the page's address, never in what was done here.
export type CodeAnswer = { id?: string; code?: string; what?: string; platform?: TillPlatform; error?: string } | null;
export type CodeAction = (was: CodeAnswer, f: FormData) => Promise<CodeAnswer>;
type Action = (f: FormData) => Promise<void>;

const when = (at: string) => new Date(at).toLocaleString("en-GB", { timeZone: "Indian/Mauritius", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function Answer({ answer, codes }: { answer: CodeAnswer; codes: TabletCode[] }) {
  if (!answer) return null;
  if (answer.error) return <div className="note danger" role="alert">{answer.error}</div>;
  // a code that was used or taken back meanwhile is no longer one to hand out
  if (codes.find((c) => c.id === answer.id)?.state !== "waiting") return null;
  return (
    <div className="note ok" role="status">
      {answer.what}: <strong>{answer.code}</strong>. It is shown this once: write it down or send it now. {answer.platform === "windows" ? "On the Windows computer, in EasyPay" : "On the tablet"}, at
      the first screen, choose &ldquo;Set up with a code&rdquo;.{answer.platform ? ` The code works on ${PLATFORM_WORDS[answer.platform]} only.` : ""}
    </div>
  );
}

// A client's tablets by code (migration 0099): one code sets up one tablet.
// A code for a new tablet in a store, a code for the tablet that replaces a
// till's, and the codes there are, with one nobody used yet to take back. A
// code that waits or is over can be removed from the list (0104); one in use
// is a tablet at work, and goes with its till. Each code is for an Android tablet
// or for a Windows computer (0166): the choice starts from what the branch's
// tills run on, or from what the till being replaced runs on.
export function Tablets({
  tenant,
  offline,
  stores,
  tills,
  codes,
  addTablet,
  moveTablet,
  endCode,
  removeCode,
}: {
  tenant: string;
  offline: boolean;
  stores: { id: string; name: string; till_platform: TillPlatform }[];
  tills: { id: string; name: string; code: string; store: string; platform: TillPlatform }[];
  codes: TabletCode[];
  addTablet: CodeAction;
  moveTablet: CodeAction;
  endCode: Action;
  removeCode: Action;
}) {
  const [added, add] = useActionState(addTablet, null);
  const [moved, move] = useActionState(moveTablet, null);
  // which store and which till the two forms are on: the platform's choice starts from it. A form goes back to its
  // first line once its code is made (onReset), and the choice with it.
  const [store, setStore] = useState(stores[0]?.id);
  const [till, setTill] = useState(tills[0]?.id);
  const which = <input type="hidden" name="tenant" value={tenant} />;
  return (
    <section className="card flush">
      <div className="card-head">
        <div>
          <h2>Tills by code</h2>
          <p>
            {offline
              ? "This client runs on its till alone: each one it bought is set up with a code, one code for one Android tablet or Windows computer. Its login sets up no till."
              : "A till can be set up with a code in place of the login: one code for one Android tablet or Windows computer."}
          </p>
        </div>
      </div>
      <form action={add} onReset={() => setStore(stores[0]?.id)} className="table-filters">
        {which}
        <select name="store" aria-label="Store" defaultValue={stores[0]?.id} onChange={(e) => setStore(e.target.value)}>
          {stores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <PlatformPick key={store} label="The new till runs on" start={stores.find((s) => s.id === store)?.till_platform} />
        <Submit>Code for a new till</Submit>
      </form>
      <Answer answer={added} codes={codes} />
      {tills.length > 0 && (
        <form action={move} onReset={() => setTill(tills[0]?.id)} className="table-filters">
          {which}
          <select name="device" aria-label="Till" defaultValue={tills[0]?.id} onChange={(e) => setTill(e.target.value)}>
            {tills.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.code}), {d.store}
              </option>
            ))}
          </select>
          <PlatformPick key={till} label="The replacement runs on" start={tills.find((d) => d.id === till)?.platform} />
          <ConfirmSubmit
            className="btn-sm"
            title="Replace this till's device?"
            text="From this moment the tablet or computer that is this till can no longer sync. One that works on its own is not stopped by this: it keeps selling. The one set up with the new code becomes this till. Filled from the old one's backup, it has everything that backup holds; with no backup, a till that worked on its own starts again from nothing."
            yes="Make the code"
          >
            Code for a replacement
          </ConfirmSubmit>
        </form>
      )}
      <Answer answer={moved} codes={codes} />
      <div className="adm-scroll">
        <table className="adm-nowrap">
          <thead>
            <tr>
              <th>Code</th>
              <th>For</th>
              <th>Runs on</th>
              <th>Made</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {codes.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No codes yet.
                </td>
              </tr>
            )}
            {codes.map((c) => (
              <tr key={c.id}>
                <td>
                  <span className="strong">····-····-{c.hint}</span>
                </td>
                <td>
                  {c.till ? `${c.till} (${c.till_code})` : "A new till"}
                  <span className="sub">{c.store}</span>
                </td>
                <td>
                  <PlatformTag platform={c.platform} />
                </td>
                <td>{when(c.made_at)}</td>
                <td>
                  {c.state === "used" ? (
                    <span className="badge green">In use since {when(c.used_at ?? c.made_at)}</span>
                  ) : c.state === "waiting" ? (
                    <span className="badge">Waiting to be used</span>
                  ) : (
                    <span className="muted">Over{c.ended_at ? `, ${when(c.ended_at)}` : ""}</span>
                  )}
                </td>
                <td>
                  {c.state !== "used" && (
                    <div className="row-actions">
                      {c.state === "waiting" && (
                        <form action={endCode}>
                          {which}
                          <input type="hidden" name="code" value={c.id} />
                          <Submit className="btn-sm">Take back</Submit>
                        </form>
                      )}
                      <form action={removeCode}>
                        {which}
                        <input type="hidden" name="code" value={c.id} />
                        <ConfirmSubmit
                          className="btn-quiet btn-sm"
                          title={`Remove the code ending ${c.hint}?`}
                          text={
                            c.state === "waiting"
                              ? "It is taken off the list for good, and sets up nothing from then on."
                              : "It is taken off the list for good. It is over already: nothing else changes."
                          }
                          yes="Remove"
                        >
                          Remove
                        </ConfirmSubmit>
                      </form>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
