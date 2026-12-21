// Where the page starts its Workers from: the core's (core/worker.js, client.js `startCore`) and the solver's (the
// `worker` of solver.json). On the web and in the local program's page they are modules beside the page, started from
// their addresses, as before. A page whose own files are served from another origin than its document, as the page of
// the VS Code extension is (apps/vscode: the files from the extension's resources, the document from the webview), may
// not start a module Worker from them, and a Worker started otherwise may not fetch them: its host names, in a
// <meta name="rnl-workers"> of the page, a bundle of each Worker made for it, one module with what it imports, with the
// address of its WebAssembly written as `"__RNL_WASM__"` (apps/vscode/build.mjs). The page fetches the bundle and the
// WebAssembly, and starts the Worker from a blob of the one, with a blob of the other in its place.
//
//   <meta name="rnl-workers" content='{"core": {"module": "core/worker.bundle.js", "wasm": "core/rnl_runtime_wasm.wasm"},
//     "solver": {"module": "solver-worker.bundle.js", "wasm": "core/rnl_solver_wasm.wasm"}}'>
//
// Addresses are relative to the page's base (`document.baseURI`, which a page with no <base> has as its own address).

/** What a bundle has where its WebAssembly's address goes: once, a string. */
const WASM = '"__RNL_WASM__"';

const named = document.querySelector('meta[name="rnl-workers"]');
const bundles = named ? JSON.parse(named.getAttribute("content") || "{}") : {};

/** The address of a file of the page, relative to its base. */
export const pageFile = (path) => new URL(path, document.baseURI);

async function fetched(path, as) {
  const response = await fetch(pageFile(path));
  if (!response.ok) throw new Error(`${path} could not be read (${response.status}).`);
  return response[as]();
}

/** A blob of the bundle `module`, with a blob of `wasm` as its WebAssembly's address. */
async function fromBlobs({ module, wasm }) {
  const [code, bytes] = await Promise.all([fetched(module, "text"), fetched(wasm, "arrayBuffer")]);
  const at = code.indexOf(WASM);
  if (at < 0 || code.indexOf(WASM, at + 1) >= 0) throw new Error(`${module} does not name its WebAssembly once.`);
  const wasmUrl = URL.createObjectURL(new Blob([bytes], { type: "application/wasm" }));
  const text = code.slice(0, at) + JSON.stringify(wasmUrl) + code.slice(at + WASM.length);
  return URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
}

/**
 * The options of `startCore` for the page's cores: none where the core's Worker is beside the page, else the blob of its
 * bundle, made once for every core the page starts.
 */
export const coreOptions = bundles.core ? { worker: await fromBlobs(bundles.core) } : {};

let solverBlob = null;
/**
 * Where the solver's Worker is started from, made when the user first solves: `worker` of solver.json beside the page,
 * else the blob of its bundle (made again by the next call when it could not be).
 */
export function solverSource(worker) {
  if (!bundles.solver) return Promise.resolve(pageFile(worker));
  solverBlob ??= fromBlobs(bundles.solver).catch((e) => {
    solverBlob = null;
    throw e;
  });
  return solverBlob;
}
