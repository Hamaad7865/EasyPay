"use client";

import { useState } from "react";

// Where the supplier takes it: to each branch its own, or all of it to one, which then sends the others their part.
export function Where({ branches, deliver, to }: { branches: { id: string; name: string }[]; deliver: "each" | "one"; to: string }) {
  const [how, setHow] = useState(deliver);
  return (
    <>
      <label className="field">
        The supplier delivers
        <select name="deliver" value={how} onChange={(e) => setHow(e.target.value === "one" ? "one" : "each")}>
          <option value="each">To each branch, its own part</option>
          <option value="one">All of it to one branch</option>
        </select>
      </label>
      {how === "one" && (
        <label className="field">
          Delivered to
          <select name="deliver_to" defaultValue={to} required>
            <option value="" disabled>Pick the branch</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
    </>
  );
}
