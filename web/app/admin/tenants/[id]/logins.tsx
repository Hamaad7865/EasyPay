"use client";

import { useState } from "react";
import { Submit } from "../../../backoffice/busy";
import { Chev } from "../../../backoffice/table-kit";
import { ConfirmSubmit } from "../../confirm";
import { Password, Pin } from "../../password";

export type Login = { id: string; name: string; role: string | null; is_active: boolean; email: string | null; has_pin: boolean; stores: string[] | null };
type Action = (f: FormData) => Promise<void>;

// A restaurant's logins as the back office shows a list: a line opens on what
// can be done to it, a new password and a new till PIN above and switching it
// off or on below, so the list itself stays a list. Switching off asks first.
export function LoginsTable({
  tenant,
  logins,
  stores,
  setBranches,
  setPassword,
  setPin,
  setActive,
}: {
  tenant: string;
  logins: Login[];
  // the client's stores; with two or more, each login says where it works (0160)
  stores: { id: string; name: string }[];
  setBranches: Action;
  setPassword: Action;
  setPin: Action;
  setActive: Action;
}) {
  const many = stores.length > 1;
  const at = (l: Login) => (l.stores === null ? "Every store" : l.stores.length > 2 ? `${l.stores.length} stores` : stores.filter((s) => l.stores!.includes(s.id)).map((s) => s.name).join(", ") || "None");
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (id: string) => setOpen((was) => (was === id ? null : id));
  return (
    <div className="adm-scroll">
      <table className="rows-open">
        <thead>
          <tr>
            <th />
            <th>Name</th>
            <th>Email</th>
            <th>Role</th>
            {many && <th>Works at</th>}
            <th>Till PIN</th>
            <th>Access</th>
          </tr>
        </thead>
        <tbody>
          {logins.length === 0 && (
            <tr>
              <td colSpan={many ? 7 : 6} className="muted">
                Nobody can sign in for this client yet. Create a login above.
              </td>
            </tr>
          )}
          {logins.map((l) => {
            const on = open === l.id;
            return [
              <tr key={l.id} className={on ? "row on" : "row"} onClick={() => toggle(l.id)}>
                <td>
                  <Chev open={on} name={l.name} onClick={() => toggle(l.id)} />
                </td>
                <td className="strong">{l.name}</td>
                <td>{l.email ?? <span className="flag">Login missing</span>}</td>
                <td>{l.role ?? <span className="muted">None</span>}</td>
                {many && <td>{at(l)}</td>}
                <td>{l.has_pin ? "Set" : <span className="muted">None</span>}</td>
                <td>
                  <span className={l.is_active ? "badge green" : "badge"}>{l.is_active ? "On" : "Off"}</span>
                </td>
              </tr>,
              on && (
                <tr key={l.id + "-open"} className="open-body">
                  <td colSpan={many ? 7 : 6}>
                    <div className="open-panel">
                      <form action={setPassword} className="open-form">
                        <input type="hidden" name="tenant" value={tenant} />
                        <input type="hidden" name="employee" value={l.id} />
                        <Password inline label={`New password for ${l.name}`} placeholder="New password, 8 or more" />
                        <Submit className="btn-sm">Set password</Submit>
                      </form>
                      <form action={setPin} className="open-form open-form-line">
                        <input type="hidden" name="tenant" value={tenant} />
                        <input type="hidden" name="employee" value={l.id} />
                        <Pin inline label={`Till PIN for ${l.name}`} placeholder={l.has_pin ? "New PIN, 4 digits" : "PIN, 4 digits"} />
                        <Submit className="btn-sm">Set PIN</Submit>
                        <span className="muted">What {l.name} types to open the till.</span>
                      </form>
                      {many && l.role !== "Owner" && (
                        <form action={setBranches} className="open-form">
                          <input type="hidden" name="tenant" value={tenant} />
                          <input type="hidden" name="employee" value={l.id} />
                          <span className="muted">Works at (none ticked is every store). It sees the sales, stock and tills of these only.</span>
                          <span style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
                            {stores.map((s) => (
                              <label key={s.id} className="check"><input type="checkbox" name="store" value={s.id} defaultChecked={l.stores?.includes(s.id) ?? false} />{s.name}</label>
                            ))}
                          </span>
                          <Submit className="btn-sm">Save stores</Submit>
                        </form>
                      )}
                      <form action={setActive} className="open-remove">
                        <input type="hidden" name="tenant" value={tenant} />
                        <input type="hidden" name="employee" value={l.id} />
                        <input type="hidden" name="active" value={l.is_active ? "false" : "true"} />
                        <span className="muted">
                          {l.is_active && l.role === "Owner" ? "Tills signed in with this login stop syncing if it is switched off." : `Access is ${l.is_active ? "on" : "off"}.`}
                        </span>
                        {l.is_active ? (
                          <ConfirmSubmit
                            className="btn-link danger"
                            title={`Switch off ${l.name}?`}
                            text={(l.role === "Owner" ? "Tills signed in with this login stop syncing. " : "") + "It can no longer open the back office. You can switch it back on here."}
                            yes="Switch off"
                          >
                            Switch off
                          </ConfirmSubmit>
                        ) : (
                          <Submit className="btn-link">Switch on</Submit>
                        )}
                      </form>
                    </div>
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}
