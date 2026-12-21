// One protocol for iframe canvases and the complete web viewer. UI adapters own presentation.
import { viewerChannel } from "./window-session.js";
import { shell } from "./shell.js";
import { sourceFromManifest, sourceFromUrl } from "./shells/web.js";
import { API_FEATURES, EMBED_FEATURES, MAX_COMMAND_BYTES, MAX_OPEN_BYTES } from "./viewer-api-contract.js";

const validId = (value) => typeof value === "string" && value.length >= 1 && value.length <= 128;

function validateOpen(message) {
  const bytes = new TextEncoder().encode(JSON.stringify(message)).byteLength;
  if (bytes > MAX_OPEN_BYTES) throw new Error(`open is ${bytes} bytes; the limit is ${MAX_OPEN_BYTES} bytes (64 MiB).`);
  if (message.requestId !== undefined && !validId(message.requestId))
    throw new Error("requestId must be a nonempty string of at most 128 characters.");
  const packages = message.packages ?? [];
  if (!Array.isArray(packages) || packages.length > 64 || packages.some(p => !p ||
      typeof p.name !== "string" || !/^[a-z0-9-]{1,128}$/.test(p.name) || typeof p.version !== "string" || !/^\d+\.\d+$/.test(p.version)))
    throw new Error("packages must contain at most 64 package names and exact major.minor versions.");
  let source;
  if (typeof message.text === "string" && typeof message.name === "string" && message.name.trim() && message.name.length <= 1024)
    source = { name: message.name, text: message.text, temporary: true };
  else if (typeof message.url === "string" && typeof message.manifest === "string") throw new Error("open takes url or manifest, not both.");
  else if (typeof message.url === "string") source = sourceFromUrl(message.url);
  else if (typeof message.manifest === "string") source = sourceFromManifest(message.manifest);
  else throw new Error("open needs text and name, url, or manifest.");
  return { source, packages };
}

function validateCommand(message) {
  const { requestId, command, args = {} } = message;
  if (!validId(requestId)) throw new Error("requestId must be a nonempty string of at most 128 characters.");
  if (!validId(command)) throw new Error("command must be a nonempty string of at most 128 characters.");
  if (!args || typeof args !== "object" || Object.getPrototypeOf(args) !== Object.prototype)
    throw new Error("args must be an object.");
  let json;
  try { json = JSON.stringify(message); }
  catch { throw new Error("The command message must be serializable as JSON."); }
  const bytes = new TextEncoder().encode(json).byteLength;
  if (bytes > MAX_COMMAND_BYTES) throw new Error(`command is ${bytes} bytes; the limit is ${MAX_COMMAND_BYTES} bytes (1 MiB).`);
  return { command, args };
}

function runPostedCommand(command, args, opener) {
  const agent = window.rnlViewer;
  if (opener) {
    const offered = agent.commands().find(({ id }) => id === command);
    if (command === "save") return { ok: false, reason: "refused", message: "Download File is unavailable through postMessage." };
    if (Object.values(offered?.args ?? {}).some((kind) => kind === "path" || kind === "path?"))
      return { ok: false, reason: "refused", message: "A command sent through postMessage cannot take a local path." };
  }
  // The agent API already limits the embed to its canvas commands and refuses commands for a person.
  return agent.run(command, args);
}

export function startViewerApi({ version, opener = false, begin = () => null, open, command = () => {}, onError = () => {} }) {
  const channel = viewerChannel(opener);
  let pending = null;
  const send = channel.send;
  function fail(request, reason, message) {
    if (request.done) return;
    request.done = true;
    request.controller.abort();
    send("error", { ...request.fields, reason, message });
  }
  function supersede(request) {
    if (request.fields.requestId !== undefined) fail(request, "superseded", "superseded");
    else { request.done = true; request.controller.abort(); } // legacy callers expect superseded opens to stay silent
  }
  async function receiveOpen(message, initial = false) {
    const fields = typeof message.requestId === "string" ? { requestId: message.requestId } : {};
    const request = { fields, done: false, controller: new AbortController() };
    let input;
    try { input = validateOpen(message); }
    catch (error) { fail(request, "invalid", String(error.message || error)); return; }
    if (pending && !pending.done) {
      supersede(pending);
    }
    pending = request;
    const current = () => pending === request && !request.done;
    const operation = begin(request.controller.signal);
    operation?.addEventListener("abort", () => { if (!request.done) supersede(request); }, { once: true });
    try {
      if (!current()) return;
      const packages = (await Promise.all(input.packages.map(async p => {
        try { return await shell.includePackage(p); }
        catch (error) { throw new Error(`${p.name} ${p.version}: ${error.message || error}`); }
      }))).flat();
      if (!current()) return;
      const result = await open(input.source, packages, current, initial, message, request.controller.signal);
      if (!current()) return;
      request.done = true;
      send("loaded", { ...fields, ...result });
    } catch (error) {
      if (!current()) return;
      const message = `Could not open the netlist: ${error.message || error}`;
      fail(request, error.reason === "declined" ? "declined" : "open-failed", error.reason === "declined" ? "declined" : message);
      if (error.reason !== "declined") onError(message);
    }
  }
  async function receiveCommand(message) {
    const fields = validId(message.requestId) ? { requestId: message.requestId } : {};
    let input;
    try { input = validateCommand(message); }
    catch (error) { send("error", { ...fields, reason: "invalid", message: error.message }); return; }
    if (pending && !pending.done) {
      send("result", { ...fields, ok: false, reason: "busy", message: "A netlist is being read." });
      return;
    }
    try {
      const result = await runPostedCommand(input.command, input.args, opener);
      send("result", { ...fields, ...result });
    } catch (error) {
      send("result", { ...fields, ok: false, reason: "failed", message: String(error.message || error) });
    }
  }
  const stop = channel.listen(message => {
    if (message.type === "open") { void receiveOpen(message); return; }
    if (message.type === "command") { void receiveCommand(message); return; }
    try { Promise.resolve(command(message)).catch(error => send("error", { message: String(error.message || error) })); }
    catch (error) { send("error", { message: String(error.message || error) }); }
  });
  send("ready", { version, features: [...API_FEATURES.filter(f => opener || f !== "opener"), ...(opener ? [] : EMBED_FEATURES)],
    maxOpenBytes: MAX_OPEN_BYTES, maxCommandBytes: MAX_COMMAND_BYTES });
  window.addEventListener("pagehide", stop, { once: true });
  return { send, open: receiveOpen };
}
