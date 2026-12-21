// A Viewer preference, separate from Auto Include and from the core's defaults. Keep the
// reading consistent within a window even if another window changes the saved preference.
import { load, save } from "./util.js";

const KEY = "include-std";
let enabled;

export function includeStd() {
  return enabled ??= load(KEY, true) !== false;
}

// A visit sent to a new window follows its sender, even if a different window
// has since changed the preference. Restoring a visit never writes settings.
export function restoreIncludeStd(value) {
  if (typeof value === "boolean") enabled = value;
}

export async function setIncludeStd(value) {
  await save(KEY, value);
  enabled = value;
}
