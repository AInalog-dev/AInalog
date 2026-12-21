// Solve > Use Outdated Layouts: the layout that a record of the solver gives a level whose circuit has changed since it
// was solved, shown all the same. The language reading is that such a record takes no effect, with the hint
// generated-circuit-changed (17), so this is off at start. It is held in memory for the window alone, not among the
// settings: each start, and each new window, reads a netlist as the language does. Every shell reads with it, as the
// core's `ignore_circuit` (state.js `outdatedLayouts`).

import { setCheck } from "./commands.js";
import { changes } from "./edits.js";
import { currentSource, isLoading, openSource } from "./open.js";
import { isLibraryChanging } from "./pool.js";
import { outdatedLayouts, setOutdatedLayouts } from "./state.js";

const ID = "toggle-outdated-layouts";

/** Turn Use Outdated Layouts on or off, and read the netlist shown again with it, its changes not applied kept. */
export async function toggleOutdatedLayouts(on = !outdatedLayouts) {
  if (isLoading() || isLibraryChanging() || on === outdatedLayouts) {
    setCheck(ID, outdatedLayouts);
    return false;
  }
  setOutdatedLayouts(on);
  setCheck(ID, on);
  const source = currentSource();
  if (source) await openSource(source, true, changes(true), false, null, null, false, { oneLine: true });
  return true;
}
