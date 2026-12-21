// The checked path in place of a native or browser chooser for the duration of one agent command.
export function agentChoice() {
  let choice = null;
  return {
    get active() { return choice !== null; },
    get overwrite() { return choice?.overwrite === true; },
    begin(path, overwrite) {
      choice = { path, overwrite: overwrite === true, used: false, exists: null };
    },
    take() {
      if (!choice) return null;
      choice.used = true;
      return choice.path;
    },
    replaces(path, ask) {
      if (!choice) return ask();
      if (!choice.overwrite) choice.exists = path;
      return choice.overwrite;
    },
    end() {
      const { used, exists } = choice ?? { used: false, exists: null };
      choice = null;
      return { used, exists };
    },
  };
}
