// File > Open Library Folder: a library read in place (units.js), from a folder the user chooses, opened on one of the
// units it offers. The manifest is a JSON file of format 2 in the folder; with several, the user picks one.

import { m } from "./i18n.js";
import { choose, inform, modal, offer } from "./dialog.js";
import { checkLibrary } from "./manifest.js";
import { showLevel } from "./manifest-bar.js";
import { pendingSave } from "./editor.js";
import { isLoading, openSource } from "./open.js";
import { shell } from "./shell.js";
import { libraryOf, unitSource } from "./units.js";

/** The most bytes of a JSON file of the folder looked at for a manifest: a library's manifest is at most this. */
const MANIFEST_BYTES = 256 * 1024 * 1024;
/** The most JSON files of the folder itself looked at for a manifest. */
const MOST_CANDIDATES = 32;

let busy = false;

/** The folder of the file at `path`, without the slash at its end. */
const folderOf = (path) => path.slice(0, path.lastIndexOf("/"));

/** A browser gives Open File and drops no access to sibling folders. Ask for the library folder
 * only for a format 2 manifest, and open that very manifest even if the folder has several. */
export async function openBrowserManifest(file) {
  if (file.size > MANIFEST_BYTES) return false;
  let text, json;
  try {
    text = await file.text();
    json = JSON.parse(text);
  } catch { return false; }
  if (json?.format !== 2 || !json.units || typeof json.units !== "object" || Array.isArray(json.units)) return false;
  while (pendingSave) await pendingSave;
  if (busy || modal() || isLoading()) return true;
  busy = true;
  try {
    checkLibrary(json);
    if (!await offer({
      title: m("Open Library Folder"),
      paragraphs: [m`Choose the folder containing ${file.name} so the browser can read the library's files.`],
      action: m("Choose Folder"),
    })) return true;
    const picked = await shell.pickLibrary();
    if (!picked) return true;
    const manifest = picked.manifests.find((f) => f.path === `${picked.root}/${file.name}`);
    if (!manifest || manifest.size !== file.size || await manifest.read() !== text) {
      throw new Error(m`The selected folder does not contain the same ${file.name}.`);
    }
    await openLibrary(json, picked.root, picked.sourceFor, file.name);
  } catch (error) {
    await inform({ title: m("Open Library Folder"), paragraphs: [m`Could not open the library: ${error.message || error}`] });
  } finally {
    busy = false;
  }
  return true;
}

/** File > Open Library Folder: a folder the user chooses, opened on a unit of the library its manifest describes. */
export async function openLibraryFolder() {
  if (!shell.pickLibrary || busy || modal() || isLoading()) return;
  busy = true;
  try {
    const picked = await shell.pickLibrary();
    if (!picked) return;
    // the manifest is one of the JSON files of the folder itself, not of a folder in it; one too large to be a
    // manifest is not read, and the user is told of it
    const own = picked.manifests.filter((f) => folderOf(f.path) === picked.root).sort((a, b) => a.path.localeCompare(b.path));
    const candidates = own.filter((f) => f.size <= MANIFEST_BYTES);
    const tooLarge = own.filter((f) => f.size > MANIFEST_BYTES).map((f) => f.name).join(", ");
    const notRead = tooLarge ? m`${tooLarge}: larger than 256 MB, the most a library's manifest may be, so not read.` : "";
    if (candidates.length > MOST_CANDIDATES) {
      throw new Error(m`The folder has ${candidates.length} JSON files, more than the ${MOST_CANDIDATES} looked at for a library's manifest.`);
    }
    const found = [];
    for (const file of candidates) {
      let json;
      try { json = JSON.parse(await file.read()); }
      catch { continue; }
      if (json && typeof json === "object" && json.format === 2 && json.units) found.push({ file, json });
    }
    if (!found.length) {
      const none = m("The folder has no library manifest: a JSON file of format 2 with units, in the folder itself.");
      throw new Error(notRead ? `${none} ${notRead}` : none);
    }
    // (with a file not read, the user chooses even the one manifest found, and is told why the other is not offered)
    const one = found.length === 1 && !notRead ? found[0] : await choose({
      title: m("Open Library Folder"),
      text: [found.length === 1 ? m("The folder has 1 library manifest. Choose it to open it.")
        : m`The folder has ${found.length} library manifests. Choose the one to open.`, notRead].filter(Boolean).join(" "),
      items: found.map((x) => ({ label: x.file.name, value: x })),
    });
    if (!one) return;
    // (a shell that makes a library's folders readable only once it is opened, the local program's, opens it now)
    const opened = one.file.open ? await one.file.open() : null;
    await openLibrary(one.json, folderOf(one.file.path), opened?.sourceFor ?? picked.sourceFor, one.file.name);
  } catch (error) {
    await inform({ title: m("Open Library Folder"), paragraphs: [m`Could not open the library: ${error.message || error}`] });
  } finally {
    busy = false;
  }
}

/**
 * Open the library whose manifest is the file `source` that the user opened (File > Open, the command line, Open With),
 * as its shell found it to be one by its content (`shell.libraryManifest`): `text`, and `sourceFor`, the shell's
 * source of a file of the library. What is wrong with the manifest is told, and so is `error`, why the shell refused it.
 */
export async function openManifestFile({ text, sourceFor, error: refused }, source) {
  const path = source.path.replaceAll("\\", "/");
  try {
    if (refused) throw refused;
    return await openLibrary(JSON.parse(text), folderOf(path), sourceFor, path.slice(path.lastIndexOf("/") + 1));
  } catch (error) {
    await inform({ title: m("Open"), paragraphs: [m`Could not open the library: ${error.message || error}`] });
    return false;
  }
}

/**
 * Open the library that the manifest `json` describes, in the folder `root`, on the unit the user picks among those it
 * offers; `sourceFor(path)` gives the shell's source of a file of it. Throws what is wrong with the manifest.
 */
export async function openLibrary(json, root, sourceFor, name) {
  const library = libraryOf(json, root, sourceFor, name);
  return openEntry(library, false);
}

/** The Library header always offers the chooser, even for a single entry. */
export async function chooseLibraryEntry(library) {
  if (busy || modal() || isLoading()) return;
  busy = true;
  try {
    await openEntry(library, true);
  } finally {
    busy = false;
  }
}

async function openEntry(library, reselect) {
  const id = !reselect && library.entries.length === 1 ? library.entries[0] : await chooseEntryUnit(library);
  if (id === null) return false;
  const opened = await openSource(unitSource(library, id), false);
  if (opened) {
    library.openedUnit = id;
    if (library.level) showLevel(library.level);
  }
  return opened;
}

/** Ask which entry to open, returning null on cancel. */
async function chooseEntryUnit(library) {
  const picked = await choose({
    title: m("Open a Unit"),
    text: m`${library.title?.en ?? library.title ?? library.name} offers ${library.entries.length} units to open.`,
    items: library.entries.map((id) => ({ label: library.label(id), value: id })),
    filter: library.entries.length > 8,
  });
  return picked ?? null;
}
