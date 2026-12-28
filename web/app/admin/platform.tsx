import { Monitor, Tablet } from "lucide-react";
import { PLATFORM_WORDS, TILL_PLATFORMS, type TillPlatform } from "@/lib/till-platform";

// What a till runs on, as the admin pages show it.
export function PlatformTag({ platform }: { platform: TillPlatform }) {
  const Icon = platform === "windows" ? Monitor : Tablet;
  return (
    <span className={platform === "windows" ? "badge blue plat" : "badge plat"}>
      <Icon aria-hidden="true" />
      {PLATFORM_WORDS[platform]}
    </span>
  );
}

// The choice between the two. Give it a key when what it starts from can change under it.
export function PlatformPick({ label, start = "android" }: { label: string; start?: TillPlatform }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {TILL_PLATFORMS.map((p) => (
        <label key={p}>
          <input type="radio" name="platform" value={p} defaultChecked={p === start} />
          {PLATFORM_WORDS[p]}
        </label>
      ))}
    </div>
  );
}
