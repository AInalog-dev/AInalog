import { m, tr } from "../i18n.js";
// A shell whose files are those of a machine behind the page, which a program there lists, reads and writes for it: the
// local shell's (shells/local.js), whose program serves the page over HTTP. It is the desktop viewer, where the desktop app
// cannot run: the same interface and the same rules (platform "desktop"), with the files of that machine: the program lists
// them for the chooser, reads them for the page, and writes the ones the user saves where they were read from, in the
// encoding they had. The core runs in the page as WebAssembly (the web shell's), and none of the web's own is here: no URL,
// no manifest, no public packages online. Solve is the web shell's, which finds the program's solver service. The settings
// are kept by the program, in a file of the user's own, not in the page's storage.
//
// What the page asks of the program is said in the program's API, its routes `api/...` (crates/rnl-viewer-serve), whatever
// carries it: a shell gives `machineShell` the transport to its program (`Machine`), and its own chooser of the machine's
// files, and is the shell made of them, with what its page cannot do said by the shell itself.
//
// A file of the machine is a source whose path is its path on that machine, so that Document paths, diagnostics and Save say
// the same as on the desktop; the page reads it, and the files it includes, by their paths, which the program serves below
// the folders it was told to allow (the folder of each file opened, and the one above it). A library read in place
// (units.js) is opened as on the desktop, from its manifest named on the command line, chosen with File › Open, or found in
// the folder chosen with File › Open Library Folder; the program then allows exactly the folders the manifest names
// (crates/rnl-viewer-serve/src/library.rs), not the manifest's own.

import web, { packWindowSession, solvedCopySnapshot, unpackWindowSession, useBundledPackages } from "./web.js";
import { agentChoice } from "./agent-choice.js";
import { decodeText } from "../core/client.js";
import { offer } from "../dialog.js";
import { sayListedInPart } from "../incoming.js";
import { sourcePath } from "../source-path.js";
import { doc } from "../state.js";
import { dirtyPaths, unappliedPaths } from "../edits.js";

/**
 * The transport of a shell to the program of its machine.
 *
 * @typedef {object} Machine
 * @property {(route: string, request?: { method?: string, body?: unknown, bytes?: Uint8Array }) => Promise<any>} api
 *   The program's API: `route` (such as "api/session", with its query) asked, with `body` sent as JSON or `bytes` as they
 *   are; resolves to the program's answer, as JSON, and rejects with the error it said.
 * @property {(path: string, again: boolean) => Promise<{ bytes: ArrayBuffer, path?: string } | { status: number, why: string }>} file
 *   The bytes of the file of the machine at `path`, read again when `again` (Reload); or, when the program does not serve
 *   it, the status it answered, 404 when the file is not there and 403 when it is not below an allowed folder, and why.
 *   On success, `path` is the host's canonical path when available. Rejects when the program cannot be reached.
 * @property {(path: string, text: string) => Promise<Uint8Array>} encodeLike `text` as bytes in the encoding of the file
 *   of the machine at `path`, as Save writes it.
 * @property {(options: { kind: "file" | "folder" | "save", start: string, name?: string, title?: string, action?: string, purpose?: string,
 *   remember: (dir: string) => void }) => Promise<{ path: string } | null>} choose The chooser of the machine's files: a
 *   file to open, a folder, or a place to save a file (`name` offered), starting in the folder `start`; `remember` is
 *   told the folder the user chose in. Null when the user cancelled.
 * @property {(path: string, options: object, overwrite: boolean) => Promise<{ path: string }>} [chooseAgent]
 *   Bind a path already checked for an agent command to the host operation that uses it.
 * @property {(session: object, file?: string) => Promise<unknown>} [newWindow] Open another host tab with a transferable session.
 * @property {() => Promise<object|null>} [initialSession] Consume that tab's startup session.
 * @property {(open: (path: string) => unknown) => void} [onOpen] Listen for disk paths passed to this tab.
 */

/** Whether a workspace path is a file of the machine: rooted, and not one of the page's own virtual places. */
const onMachine = (path) => typeof path === "string" && path.startsWith("/") && !path.startsWith("/<");

const folderOf = (path) => (path ? path.slice(0, path.lastIndexOf("/")) || "/" : "");

/**
 * The shell of a page whose files are those of the machine of the program that `machine` reaches.
 *
 * @param {Machine} machine
 * @returns {Promise<import("../shell.js").Shell>}
 */
export async function machineShell(machine) {
  const { api } = machine;
  const session = await api("api/session");

  /** The public packages bundled beside the program, as the desktop's: none in the program alone. */
  const publicPackages = () => api("api/public-packages");
  // their files, read once, for the core in the page to find packages in by name (web.js useBundledPackages)
  useBundledPackages(publicPackages().then(async (info) => {
    const files = {};
    for (const p of info.packages || []) files[p.path] = decodeText(await fileBytes(p.path));
    return { files, dirs: info.dirs || [] };
  }));

  // The paths read from the machine and the canonical names its watcher reports, which may differ for a link or by case.
  const machineFiles = new Map();
  const watchPage = crypto.randomUUID();
  let commentWatch = { folder: null, pending: null, refresh: false };
  let pendingWatch = Promise.resolve();

  function watchFolder(watch) {
    if (watch.pending) return watch.pending;
    const request = pendingWatch.then(() => api("api/watch-folders", { method: "POST", body: { page: watchPage, folder: watch.folder } }));
    watch.pending = request;
    const finished = () => { watch.pending = null; };
    pendingWatch = request.then(finished, finished);
    return request;
  }

  /** A file's bytes, as the program serves it; rejects when it does not (it is not there, or not below an allowed folder). */
  async function fileBytes(path) {
    const got = await machine.file(path, false);
    if (got.bytes === undefined) throw new Error(`${path} could not be read (${got.status}).`);
    return new Uint8Array(got.bytes);
  }

  /** A file's bytes, or null when the program does not serve it (it is not there, or not below an allowed folder); `why` says. */
  async function readBytes(path, again) {
    let got;
    try {
      got = await machine.file(path, Boolean(again));
    } catch {
      throw new Error("the program that serves the files cannot be reached; has it been stopped?");
    }
    if (got.status === 404 || got.status === 403) return { bytes: null, why: got.why };
    if (got.bytes === undefined) throw new Error(`${path} could not be read (${got.status}).`);
    machineFiles.set(path, got.path ?? path);
    return got;
  }

  /**
   * A file of the machine as the page opens it: named by its path, read when asked and each time again for Reload, with the
   * files it includes read the same way, by their paths.
   */
  function machineSource(path) {
    return {
      name: path,
      path,
      machineFile: true,
      // read at once, while the Library is indexed and the core loads, not when they are done (the web shell's build)
      prefetch: true,
      async open(again) {
        const got = await readBytes(path, again);
        if (got.bytes === null) throw new Error(`${path} could not be read${got.why ? `: ${got.why}` : "."}`);
        return { path, text: decodeText(got.bytes) };
      },
      async poolBytes(file) {
        if (!onMachine(file)) return null;
        return (await readBytes(file, false)).bytes;
      },
      async read(file, again) {
        if (!onMachine(file)) return null;
        const { bytes } = await readBytes(file, again);
        return bytes === null ? null : decodeText(bytes);
      },
    };
  }

  // the folder the chooser starts in: that of the file named on the command line, then the one last chosen from
  let lastDir = session.initial[0] ? session.initial[0].slice(0, session.initial[0].lastIndexOf("/")) || "/" : session.home || "";
  const remember = (dir) => {
    lastDir = dir;
    save("local-last-folder", dir).catch(() => {});
  };
  /** Keep a setting in the program's file. */
  const save = (key, value) => api("api/settings", { method: "PUT", body: { key, value } });
  // The path an agent gave the command it runs (agent-api.js), which the program checked (`agentPath`), in place of the
  // chooser: `{ path, overwrite, used, exists }`, from `agentChoose` until `agentChosen`; null while a person runs the commands.
  const choice = agentChoice();
  /**
   * The chooser of the machine's files, which tells the folder chosen in (`remember`); while an agent runs a command, the
   * path it gave, and no dialog.
   */
  const choose = (options) => {
    const path = choice.take();
    if (path === null) return machine.choose({ ...options, remember });
    return machine.chooseAgent ? machine.chooseAgent(path, options, choice.overwrite) : Promise.resolve({ path });
  };
  /**
   * Whether to replace the file `exists`, which is there: the person says (`ask`); an agent said it with `overwrite`, and a
   * file it did not say to replace is kept, and the command ends as the person's Cancel ends it, which the agent is told.
   */
  const replaces = choice.replaces;

  // what the web shell has that is the web's own: none of it here (a URL, a manifest, public packages online, the Viewer API)
  const {
    includeLibrary: _library, publicPackages: _published, includePackage: _include, externalFile: _external,
    pickManifest: _pickManifest, sourceFromManifestJson: _manifestJson, saveManifest: _saveManifest,
    // (the desktop has no additional page limit; a host can give one in its session)
    projectLimits: _limits, ...shared
  } = web;

  /**
   * Bytes the page made (a project's archive, an image), written by the program as the file the user chose in the chooser
   * of the machine's files, as Save As writes one: a file that is there is replaced only when the user says so. What was
   * written, or null when the user cancelled.
   */
  async function writeChosen({ name, start, title }, make) {
    const chosen = await choose({ kind: "save", start, name, title, action: tr("Save") });
    if (!chosen) return null;
    // (the bytes are made once the place is known, as the desktop makes them after its dialog)
    const blob = await make();
    if (session.outputBytes && blob.size > session.outputBytes) throw new Error(m("The output is too large to save in this viewer."));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const at = (overwrite) => `api/write?${new URLSearchParams({ to: chosen.path, ...(overwrite ? { overwrite: "1" } : {}) })}`;
    let written = await api(at(false), { bytes });
    if (written.exists) {
      const replace = await replaces(written.exists, () => offer({ title, paragraphs: [m`${written.exists} exists already. Replace it?`], action: tr("Replace") }));
      if (!replace) return null;
      written = await api(at(true), { bytes });
    }
    return written.path;
  }

  /**
   * Open the library whose manifest is the file of the machine at `path`: the program allows the folders it names and
   * gives its text, and the files of its package folders, which a unit's build is given (web.js `prepare`); null, with
   * nothing allowed, when the file is no library's manifest. What the program refuses is said as the library's error.
   */
  async function openLibraryAt(path) {
    let library;
    try {
      ({ library } = await api("api/library", { method: "POST", body: { path } }));
    } catch (error) {
      error.refused = true;
      throw error;
    }
    if (!library) return null;
    const sourceFor = (file) => ({ ...machineSource(file), libraryFiles: library.packages });
    return { text: library.text, sourceFor };
  }

  // a library's manifest chosen with File › Open, opened already (`pick`), until the page asks about it (`libraryManifest`)
  const chosenLibraries = new Map();
  // the archive of the project saved or opened last, whose folder and name Save Project offers again, as the desktop does
  let lastProject = null;
  // the folder the user chose to open a project in, ending in "/" (projectRoot)
  let extraction = null;
  // the last solve shown: whether its copy is one file, and the file solved (Save Solved Copy As)
  let solved = null;

  return {
    ...shared,
    platform: "desktop",
    ...(session.outputBytes ? { projectLimits: { projectBytes: session.outputBytes } } : {}),
    // the VS Code host supplies the language it is shown in
    systemLanguages: session.language ? [session.language] : undefined,
    // a file that changes on disk is read again at once in this run: --reload-on-change (disk-changes.js)
    reloadOnChange: session.reloadOnChange === true,
    startMinimal: () => session.minimal === true,
    // a file of an earlier version of the language: the release of the old viewer, which has no local program, and the old
    // web viewer, where the file is opened by hand (old-version.js)
    oldViewer: "release-and-page",
    /** The file named on the command line, the first of them; else none. */
    initial() {
      return Promise.resolve(session.initial.length > 0 ? machineSource(session.initial[0]) : null);
    },
    onOpen(handler) { machine.onOpen?.((path) => handler(machineSource(path))); },
    ...(machine.newWindow ? {
      async newWindow(visit) {
        const packed = await packWindowSession(visit, null, { machine: true, limit: session.windowLimit });
        return machine.newWindow(packed, visit.entry?.machineFile && !visit.entry.readonly ? visit.entry.path : undefined);
      },
    } : {}),
    /**
     * The session of a new window (New Window): its files of the machine are read from the machine again, as the desktop's
     * new window reads them from disk, with the texts applied and not saved over them (`edits`, navigation.js); the web
     * shell's handoff carries the rest.
     */
    async initialSession() {
      if (machine.initialSession) return unpackWindowSession(await machine.initialSession(), machineSource);
      const session = await web.initialSession();
      if (!session) return null;
      const fromMachine = (source) => {
        if (!source || source.temporary || !onMachine(source.path)) return source;
        const read = machineSource(source.path);
        return source.view ? { ...read, entrySource: read, view: source.view } : read;
      };
      session.entry = fromMachine(session.entry);
      session.path = session.path.map((step) => ({ ...step, entry: fromMachine(step.entry) }));
      session.pool = session.pool.map((item) => (onMachine(item.path) ? { ...item, ...web.poolItem(machineSource(item.path)) } : item));
      return session;
    },
    /** The chooser of the machine's files. */
    async pick(kind) {
      if (kind !== "file") return null;
      const chosen = await choose({ kind: "file", start: lastDir, purpose: choice.active ? undefined : "open-file" });
      if (!chosen) return null;
      if (choice.active) return machineSource(chosen.path);
      // a library's manifest allows the folders it names: not its own and the one above, which a netlist opened allows
      const library = await openLibraryAt(chosen.path).catch((error) => ({ error }));
      if (library) {
        chosenLibraries.set(chosen.path, library);
        return machineSource(chosen.path);
      }
      await api("api/open", { method: "POST", body: { path: chosen.path } });
      return machineSource(chosen.path);
    },
    /**
     * A library read in place (library-open.js): the manifest among the files opened, told by its content, whose folders
     * the program then allows; and the folder chosen for File › Open Library Folder, with the JSON files of the folder
     * itself, each read without anything allowed, and the one chosen opened as a manifest opened is.
     */
    async libraryManifest(path) {
      // (an agent's file opens as itself: see `pick`)
      if (choice.active) return null;
      const chosen = chosenLibraries.get(path);
      chosenLibraries.delete(path);
      if (chosen?.error) throw chosen.error;
      return chosen ?? openLibraryAt(path);
    },
    async pickLibrary() {
      const chosen = await choose({ kind: "folder", start: lastDir, title: m("Open Library Folder"), action: tr("Open") });
      if (!chosen) return null;
      const folder = await api("api/library-folder", { method: "POST", body: { dir: chosen.path } });
      const read = async (path) => (await api("api/manifest", { method: "POST", body: { path } })).text ?? "";
      const open = async (path) => {
        const library = await openLibraryAt(path);
        if (!library) throw new Error(m`${path} is no longer a library's manifest.`);
        return library;
      };
      const manifests = folder.manifests.map(({ path, size }) => ({
        path, name: path.slice(folder.root.length + 1), size, read: () => read(path), open: () => open(path),
      }));
      return { root: folder.root, manifests, sourceFor: machineSource };
    },
    /** Include File, and Include Folder: from the machine of the program. */
    async include(kind) {
      if (kind !== "file" && kind !== "folder") return [];
      const chosen = await choose({
        kind: kind === "folder" ? "folder" : "file",
        start: lastDir,
        title: kind === "folder" ? m("Choose Folder") : undefined,
        action: kind === "folder" ? tr("Choose") : undefined,
      });
      if (!chosen) return [];
      if (kind === "file") {
        if (!choice.active) await api("api/open", { method: "POST", body: { path: chosen.path } });
        return [web.poolItem(machineSource(chosen.path))];
      }
      // the program allows the folder and lists it as the desktop's Include Folder does (rnl_files::walk), by the core's suffixes
      const listed = await api("api/folder", { method: "POST", body: { dir: chosen.path } });
      // (a folder with more files than are listed is included in part: said, as every shell says it)
      sayListedInPart(listed);
      return listed.files.map((path) => web.poolItem(machineSource(path)));
    },
    // another file of the document, opened from the Library, a diagnostic or an include: read from the machine too
    sourceForFile(source, document, index) {
      const full = sourcePath(document, document.files[index]);
      return onMachine(full) ? machineSource(full) : web.sourceForFile(source, document, index);
    },
    sourceForPath: (source, full) => (onMachine(full) ? machineSource(full) : web.sourceForPath(source, full)),
    /** Write the files where they were read from, as the desktop does (decision 0011): asked about one that changed on disk. */
    async save(source, files, overwrite, encoding) {
      const saved = await api("api/save", {
        method: "POST",
        body: {
          entry: source?.path ?? files[0].path,
          files: files.map(({ path, name, text, read, copy_if_read_only }) => ({ path, name, text, read, copy_if_read_only })),
          overwrite: overwrite === true,
          encoding: encoding ?? "preserve",
        },
      });
      if (saved.readOnly) return { readOnly: true };
      return saved.changed?.length ? { changed: saved.changed } : { written: saved.written };
    },
    /** Save As: where the user says, on the machine of the program; the file written is the netlist from then on. */
    async saveAs(source, file, encoding, { newOnly = false } = {}) {
      const options = {
        kind: "save",
        start: lastDir,
        name: file.name.split("/").pop(),
        title: m("Save As"),
        action: tr("Save"),
      };
      const chosen = await (newOnly ? machine.choose({ ...options, remember, purpose: "comment-copy" }) : choose(options));
      if (!chosen) return null;
      if (newOnly && !session.nativeSaveTarget) await api("api/allow", { method: "POST", body: { dir: folderOf(chosen.path) } });
      const body = { source: onMachine(source?.path) ? source.path : null, to: chosen.path, text: file.text, encoding: encoding ?? "preserve",
        ...(newOnly ? { newOnly: true } : {}) };
      let written = await api("api/save-as", { method: "POST", body });
      if (written.exists) {
        if (newOnly) throw new Error(m("Choose a new file name for the comment copy."));
        // a file of that name is there: nothing was written, and the user says whether it is to be replaced
        const replace = await replaces(written.exists, () => offer({ title: m("Save As"), paragraphs: [m`${written.exists} exists already. Replace it?`], action: tr("Replace") }));
        if (!replace) return null;
        written = await api("api/save-as", { method: "POST", body: { ...body, overwrite: true } });
      }
      // (an agent writes below a folder allowed already, which the program looks at)
      if (newOnly || !choice.active) await api("api/open", { method: "POST", body: { path: written.path } });
      return machineSource(written.path);
    },
    /** Add PATH: a folder of the machine of the program, chosen as Include Folder's is. */
    async pickPath() {
      const chosen = await choose({ kind: "folder", start: lastDir, title: m("Choose Folder"), action: tr("Choose") });
      return chosen?.path ?? null;
    },
    /**
     * The packages and netlists of a PATH folder, as lookup finds them there, and with `subfolders` those of the folders
     * below it: the program lists a folder only when the settings have it as PATH (and with its sub-folders, for those).
     */
    pathPackages: (dir, subfolders = false) => api(`api/path?${new URLSearchParams({ dir, ...(subfolders ? { subfolders: "1" } : {}) })}`),
    /** The public packages bundled beside the program, which the Library lists and Help › Public Packages says, as the desktop's. */
    bundledPackages: publicPackages,
    /** The bytes of a file of the machine, such as a PATH file that Save Project holds (project.js). */
    readFile: fileBytes,
    /** `text` as bytes in the encoding of the file of the machine at `path`, as Save writes it (project.js, for an edited file). */
    encodeLike: (path, text) => machine.encodeLike(path, text),
    /** Save Project, as the desktop's: the archive written where the user says, on the machine of the program. */
    async saveProject(name, build) {
      const offered = lastProject ? lastProject.split("/").pop() : name;
      const path = await writeChosen({ name: offered, start: folderOf(lastProject) || lastDir, title: m("Save Project") }, build);
      if (!path) return false;
      lastProject = path;
      return path;
    },
    /** Open Project, as the desktop's: an archive of the machine of the program. */
    async pickProject() {
      const chosen = await choose({ kind: "file", start: folderOf(lastProject) || lastDir, title: m("Open Project") });
      if (!chosen) return null;
      const { path } = await api("api/open", { method: "POST", body: { path: chosen.path } });
      return { name: path.split("/").pop(), path, bytes: await fileBytes(path) };
    },
    /** The folder to open a project in, which the user chooses; files of the project already there are replaced only when the user says. */
    async projectRoot(picked, manifest) {
      extraction = null;
      const chosen = await choose({ kind: "folder", start: folderOf(picked.path) || lastDir, title: m("Choose the folder to open the project in"), action: tr("Choose"), purpose: "open-project" });
      if (!chosen) return null;
      const { dir, project } = await api("api/project-folder", { method: "POST", body: { dir: chosen.path } });
      const { existing } = await api("api/project-existing", { method: "POST", body: { project, paths: manifest.files.map((f) => f.path) } });
      if (existing.length) {
        const shown = existing.slice(0, 5).join(", ") + (existing.length > 5 ? m`, and ${existing.length - 5} more` : "");
        const replace = await offer({ title: m("Open Project"), paragraphs: [m`The folder already has files of this project: ${shown}.`, m("Replace them?")], action: tr("Replace") });
        if (!replace) return null;
      }
      const root = `${dir.replace(/\/$/, "")}/`;
      extraction = { root, project, existing: new Set(existing) };
      return root;
    },
    /** Write a project read into its folder, on the machine of the program: its entry, and its pool as Library files. */
    async projectSource(read, picked) {
      const plan = extraction;
      extraction = null;
      for (const [path, bytes] of Object.entries(read.bytes)) {
        if (!plan || !path.startsWith(plan.root)) throw new Error(`${path} is not in the folder chosen for the project.`);
        const name = path.slice(plan.root.length);
        const query = new URLSearchParams({ path: name });
        if (plan.project) {
          query.set("project", plan.project);
          if (plan.existing.has(name)) query.set("overwrite", "1");
        }
        await api(`api/project-file?${query}`, { bytes });
      }
      lastProject = picked.path ?? lastProject;
      return { source: machineSource(read.entry), items: read.pool.map((path) => web.poolItem(machineSource(path))) };
    },
    /** Export Image, as the desktop's: the image written where the user says. */
    saveImage: (name, blob) =>
      writeChosen({ name, start: folderOf(doc?.path) || lastDir, title: m("Export Image") }, () => blob),
    /** Solve, as the web shell's with the program's solver; the program keeps the solve, for Save Solved Copy As. */
    async solve(source, settings, edits) {
      const answer = await web.solve(source, settings, edits);
      const snapshot = session.solvedCopy ? solvedCopySnapshot() : null;
      solved = { solveId: answer.solve_id, oneFile: answer.report?.one_file === true,
        entry: snapshot?.entry ?? answer.document?.path ?? doc?.path ?? "", snapshot };
      return answer;
    },
    /**
     * Save Solved Copy As: the program saves the copy associated with this tab's preview, as one file where the
     * user says, or into a folder the user chooses, with the files it read beside it; never over a file it read.
     */
    async saveSolved(encoding) {
      if (!solved) throw "solve the netlist first: there is no solve to save";
      const { entry, oneFile, snapshot, solveId } = solved;
      if (session.solvedCopy && !snapshot) throw new Error("the solver did not return the files of the copy");
      if (!session.solvedCopy && !solveId) throw new Error("the solver did not identify this preview; update the local viewer");
      const name = entry.split("/").pop() || "netlist";
      const dot = name.lastIndexOf(".");
      const copy = dot > 0 ? `${name.slice(0, dot)}-solved${name.slice(dot)}` : `${name}-solved`;
      const start = folderOf(entry) || lastDir;
      const purpose = "save-solved";
      const chosen = oneFile
        ? await choose({ kind: "save", start, name: copy, title: m("Save Solved Copy As"), action: tr("Save"), purpose })
        : await choose({ kind: "folder", start, title: m("Save the Solved Files Into a Folder"), action: tr("Choose"), purpose });
      if (!chosen) return null;
      // (a folder chosen is allowed as one included is: the copy is written into it)
      if (!oneFile && !snapshot) await api("api/allow", { method: "POST", body: { dir: chosen.path } });
      const body = { to: chosen.path, encoding: encoding ?? "preserve" };
      if (solveId) body.solve_id = solveId;
      if (snapshot) {
        // Prepare the copy only after choosing a destination. Keep the preview's edited files unchanged.
        const prepared = await snapshot.prepare();
        const size = prepared.files.reduce((sum, file) => sum + (file.text?.length ?? 0), 0);
        if (session.outputBytes && size > session.outputBytes) throw new Error(m("The output is too large to save in this viewer."));
        body.copy = { ...prepared, oneFile };
      }
      let saved = await api("api/save-solved", { method: "POST", body });
      if (saved.exists) {
        const conflicts = saved.conflicts;
        const paragraphs = conflicts?.length > 1
          ? [m`The chosen folder already contains ${conflicts.length} of the files to save.`, m("Replace them?")]
          : [m`${saved.exists} exists already. Replace it?`];
        const replace = await replaces(saved.exists, () => offer({ title: m("Save Solved Copy As"), paragraphs, action: tr("Replace") }));
        if (saved.confirm) {
          saved = await api("api/save-solved", { method: "POST", body: { to: body.to, confirm: saved.confirm, cancel: !replace } });
          if (!replace) return null;
        } else {
          if (!replace) return null;
          saved = await api("api/save-solved", { method: "POST", body: { ...body, overwrite: true } });
        }
      }
      return { to: saved.to, written: saved.written, copied: saved.copied };
    },
    // the comment files beside a netlist read from the machine (comment-files.js): the names of its folder, in a folder the
    // program allows only, and the core's answer on disk; a netlist the page was given is looked at as the web page does
    commentNames: (source, path) =>
      machineFiles.has(path)
        ? api(`api/comment-names?${new URLSearchParams({ dir: path.slice(0, path.lastIndexOf("/")) || "/" })}`)
        : shared.commentNames(source, path),
    confirmCommentFile: async (source, candidate, netlist, format) =>
      machineFiles.has(netlist)
        ? (await api("api/comment-file", { method: "POST", body: { candidate, source: netlist, format: format ?? null } })).confirmed === true
        : shared.confirmCommentFile(source, candidate, netlist, format),
    // a new comment file beside a netlist read from the machine (comment-files.js), in a folder the program allows, never
    // over a file there; beside a netlist the page was given, as the web page makes one
    createFile: async (source, path, text) => {
      if (!machineFiles.has(source?.path)) return shared.createFile(source, path, text);
      await api("api/create", { method: "POST", body: { path, text } });
    },
    /**
     * What changed on disk since the version `since` (disk-changes.js): the program looks at the files the page read. The
     * page asks once a second, which tells the program that it is still open, and how many files have changes saved
     * nowhere (the program does not stop while there are).
     */
    async fileChanges(since) {
      const watch = commentWatch;
      const answer = await api(`api/changes?since=${since}&page=${watchPage}&unsaved=${new Set([...dirtyPaths(), ...unappliedPaths()]).size}`);
      if (watch === commentWatch) {
        if (watch.refresh) {
          watch.refresh = false;
          answer.commentFilesChanged = true;
        }
        // Restore a retired watch in the background so this poll can deliver its file changes immediately.
        if (watch.folder && !watch.pending && answer.watchingCommentFolder === false) {
          void watchFolder(watch).then(() => { watch.refresh = true; }, () => {});
        }
      }
      if (!answer.changed?.length || !doc) return answer;
      const changed = new Set(answer.changed);
      for (const f of doc.files) {
        const path = sourcePath(doc, f);
        if (changed.has(machineFiles.get(path))) changed.add(path);
      }
      return { ...answer, changed: [...changed] };
    },
    async watchCommentFolder(path) {
      const folder = machineFiles.has(path) ? path.slice(0, path.lastIndexOf("/") + 1) : null;
      if (folder !== commentWatch.folder) commentWatch = { folder, pending: null, refresh: false };
      await watchFolder(commentWatch);
    },
    /** A format chosen for a file of the machine is kept for the next start, as the desktop keeps it. */
    keepsFormat: (path) => machineFiles.has(path),
    /** A file of a PATH folder, read from the machine as a file opened is. */
    pathItem(path) {
      const source = { ...machineSource(path), library: true };
      return { source, read: web.poolItem(source).read };
    },
    /**
     * A path an agent gave a command (agent-api.js), as the program resolves it, when it is below a folder allowed already
     * (`kind` "file", "folder" or "write"); it rejects with why not. Nothing is allowed by it.
     */
    agentPath: async (path, kind) => (await api("api/agent-path", { method: "POST", body: { path, kind } })).path,
    /** Give the command an agent runs next the path it checked, in place of the chooser; `overwrite`, whether to replace a file. */
    agentChoose: choice.begin,
    /** The command is done: whether it took the path, and the file it did not replace (`exists`), or null. */
    agentChosen: choice.end,
    // an agent that controls the page through the program, when it was started with --agent-control (agent-api.js)
    ...(session.control === true ? {
      /** The next request of the agent, waited for by the program up to 25 s: `{ id, request }`, or null for none. */
      controlNext: (page) => api(`api/control/next?page=${encodeURIComponent(page)}`),
      /** The answer to the request `id`. */
      controlDone: (id, answer) => api("api/control/done", { method: "POST", body: { id, answer } }).then(() => undefined),
    } : {}),
    // the settings are the program's: in a file of the user's own
    loadSettings: async () => api("api/settings"),
    saveSetting: (key, value) => save(key, value).then(() => undefined),
  };
}
