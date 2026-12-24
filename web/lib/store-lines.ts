// Many stores typed or pasted at once in /admin (platform.add_stores, 0162): a line each,
//
//   Rose Hill, RH, Royal Road, Rose Hill, 5 123 4567
//
// its name, its code, its address and its phone. Only the name is needed. The page shows what it read before anything
// is added, and the server reads the same text again with this, so what is added is what was shown.
//
// Three ways in, told apart line by line:
//   copied from Excel or Google Sheets   the cells are apart by tabs, and each column is what its place says.
//   typed with commas (or semicolons)    the first is the name, the second the code. The last is the phone when it
//                                        looks like one (seven digits or more), and what is between is the address,
//                                        commas and all.
//   "in quotes"                          is one piece, whatever is in it: a comma, or an address on two lines, which
//                                        is how a spreadsheet copies one.
// A code left out is given: the next free of S2, S3 and so on. A first line of headings (Name, Code…) is skipped.

export type StoreLine = {
  line: number; // which store of the list it is, from 1
  name: string;
  code: string;
  given: boolean; // the code was not typed
  address: string;
  phone: string;
  error: string | null;
};

const NAME = 80, ADDRESS = 240, PHONE = 40; // as Company details takes them
const MOST = 100; // as platform.add_stores does

// Where the stores just added are: $1 the client, $2 the lines as JSON. Left blank, an address or a phone stays empty
// and the store prints the business's. Company details changes them the same way.
export const PLACE_STORES = `update stores s set address = nullif(btrim(l.address), ''), phone = nullif(btrim(l.phone), '')
  from jsonb_to_recordset($2::jsonb) as l(code text, address text, phone text)
 where s.tenant_id = $1 and s.code = l.code and (btrim(l.address) <> '' or btrim(l.phone) <> '')`;

const looksPhone = (s: string) => /^[+()\d\s./-]+$/.test(s) && s.replace(/\D/g, "").length >= 7;

// The text cut into lines and each line into its pieces, quotes minded. Says too whether a line's pieces are columns.
function cut(text: string): { cells: string[]; columns: boolean }[] {
  const out: { cells: string[]; columns: boolean }[] = [];
  const t = text.replace(/\r\n?/g, "\n");
  let i = 0;
  while (i < t.length) {
    const end = t.indexOf("\n", i) < 0 ? t.length : t.indexOf("\n", i);
    // a quoted name first: what sets the pieces apart is looked for after it
    const plain = t.slice(i, end).replace(/"[^"]*"/g, "");
    const by = plain.includes("\t") ? "\t" : (/[,;]/.exec(plain)?.[0] ?? ",");
    const cells: string[] = [];
    for (;;) {
      const rest = t.slice(i);
      const quoted = /^[^\S\n\t]*"((?:[^"]|"")*)"[^\S\n\t]*/.exec(rest);
      const after = quoted ? rest[quoted[0].length] : undefined;
      if (quoted && (after === undefined || after === "\n" || after === by)) {
        cells.push(quoted[1].replace(/""/g, '"'));
        i += quoted[0].length;
      } else {
        let to = i;
        while (to < t.length && t[to] !== "\n" && t[to] !== by) to++;
        cells.push(t.slice(i, to));
        i = to;
      }
      if (t[i] !== by) break;
      i++;
    }
    i++; // the end of the line
    out.push({ cells: cells.map((c) => c.split("\n").map((l) => l.trim()).filter(Boolean).join("\n")), columns: by === "\t" });
  }
  return out.filter((l) => l.cells.some(Boolean));
}

const heading = (cells: string[]) => /^((store|branch|shop)( name)?|name)$/i.test(cells[0]) && /^((store|branch|shop) )?code$/i.test(cells[1] ?? "");

export function storeLines(text: string, taken: string[]): StoreLine[] {
  let rows = cut(text);
  if (rows.length > 1 && heading(rows[0].cells)) rows = rows.slice(1);
  const used = new Set(taken);
  const read = rows.map(({ cells, columns }, n): StoreLine => {
    const [name, code = "", ...more] = cells;
    let address = "", phone = "", error: string | null = null;
    if (columns) {
      [address = "", phone = ""] = more;
      if (more.slice(2).some(Boolean)) error = "There are more than four columns. Copy the name, the code, the address and the phone only.";
    } else {
      const pieces = more.filter(Boolean);
      if (pieces.length > 0 && looksPhone(pieces[pieces.length - 1])) phone = pieces.pop()!;
      address = pieces.join(", ");
    }
    const upper = code.toUpperCase();
    if (!name) error ??= "It has no name.";
    else if (name.length > NAME) error ??= `The name is longer than ${NAME} letters.`;
    if (upper && !/^[A-Z0-9]{1,12}$/.test(upper)) error ??= `"${code}" is not a code: 1 to 12 letters or digits, no spaces. To leave the code out, keep its place empty: ${name || "Name"}, , address`;
    else if (upper && taken.includes(upper)) error ??= `The code ${upper} is already used by this client.`;
    else if (upper && used.has(upper)) error ??= `The code ${upper} is on two lines.`;
    if (address.length > ADDRESS) error ??= `The address is longer than ${ADDRESS} letters.`;
    if (phone.length > PHONE) error ??= `The phone is longer than ${PHONE} letters.`;
    if (n >= MOST) error ??= `That is more than ${MOST} stores. Add them in two goes.`;
    if (upper) used.add(upper);
    return { line: n + 1, name: name.replace(/\n/g, " "), code: upper, given: !upper, address, phone: phone.replace(/\n/g, " "), error };
  });
  // the codes typed anywhere in the list are taken before one is given
  let next = 2;
  for (const s of read) {
    if (s.code) continue;
    while (used.has(`S${next}`)) next++;
    s.code = `S${next++}`;
  }
  return read;
}
