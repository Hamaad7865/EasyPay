// The till a report is for. A report's figures are of All tills until one is picked at the top of the page, beside
// the branch (app/backoffice/till-picker.tsx). The pick is in the page's address (till=<id>) and not kept in the
// browser as the branch is: a report opened afresh is always every till's, so nobody reads one till's figures as the
// shop's.

export type Till = {
  id: string;
  name: string;
  code: string | null;
  store_id: string;
  // it was removed, and what it sold is still in the reports: it is offered after the others
  gone: boolean;
};

type Asked = Record<string, string | string[] | undefined>;

// The tills there are to pick from: the picked branch's, or everybody's under All branches.
export const tillsAt = (all: Till[], store: string | null): Till[] => all.filter((t) => store === null || t.store_id === store);

// The till an address asks for, read against the ones there are: a till of another branch than the one picked, another
// account's, or anything typed, is All tills (null).
export function tillOf(sp: Asked, all: Till[], store: string | null): string | null {
  const want = Array.isArray(sp.till) ? sp.till[0] : sp.till;
  return want ? (tillsAt(all, store).find((t) => t.id === want)?.id ?? null) : null;
}

// What a till is called in a list: its name, with its code when another till of the same branch has the same name.
export function tillName(t: Till, all: Till[]): string {
  const twin = all.some((x) => x.id !== t.id && x.store_id === t.store_id && x.name === t.name);
  return t.name + (twin && t.code ? ` ${t.code}` : "") + (t.gone ? " (removed)" : "");
}

// The till on a link to another report, after its other ?parameters.
export const withTill = (till: string | null) => (till ? `&till=${till}` : "");
