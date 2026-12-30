// What a till runs on (0166): an Android tablet or a Windows computer. Read in the browser too, so nothing of the
// server is in here.
export const TILL_PLATFORMS = ["android", "windows"] as const;
export type TillPlatform = (typeof TILL_PLATFORMS)[number];
export const PLATFORM_WORDS: Record<TillPlatform, string> = { android: "Android", windows: "Windows" };

// what a form sent, or null when it is neither: nothing is guessed about a choice that was not made
export const asTillPlatform = (v: unknown): TillPlatform | null => TILL_PLATFORMS.find((p) => p === v) ?? null;

// "2 Android, 1 Windows"; one kind only is named alone, and no till at all is nothing to say
export function platformCount(android: number, windows: number): string {
  if (android + windows === 0) return "";
  if (windows === 0) return "Android";
  if (android === 0) return "Windows";
  return `${android} Android, ${windows} Windows`;
}
