// What each branch holds of one line, when there are too many branches for a column each.
export const COLUMNS = 6;

// a few names and how many more: "Curepipe, Rose Hill and 9 more"
export const someOf = (names: string[], n = 2) => (names.length <= n + 1 ? names.join(", ") : `${names.slice(0, n).join(", ")} and ${names.length - n} more`);

export function PerBranch({ branches, at, lowAt }: { branches: { id: string; name: string }[]; at?: Record<string, string>; lowAt?: string[] }) {
  return (
    <ul className="per-branch">
      {branches.map((b) => (
        <li key={b.id} className={lowAt?.includes(b.name) ? "low" : undefined}>
          <span>{b.name}</span> <strong>{at?.[b.id] ?? "0"}</strong>
        </li>
      ))}
    </ul>
  );
}
