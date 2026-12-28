// till-platform.test.mjs — what a till runs on, as /admin reads and says it.
// Usage: node lib/till-platform.test.mjs
import { asTillPlatform, platformCount } from "./till-platform.ts";

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? "PASS " : "FAIL ") + name + (extra !== undefined ? " " + extra : ""));
  if (!cond) failures++;
}
check("the two there are", asTillPlatform("android") === "android" && asTillPlatform("windows") === "windows");
check("anything else is no choice", [null, undefined, "", "Windows", "ios"].every((v) => asTillPlatform(v) === null));
check("both kinds are counted", platformCount(2, 1) === "2 Android, 1 Windows", platformCount(2, 1));
check("one kind is only named", platformCount(3, 0) === "Android" && platformCount(0, 1) === "Windows");
check("no till, nothing said", platformCount(0, 0) === "");
process.exit(failures ? 1 : 0);
