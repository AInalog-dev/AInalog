// IndexedDB persistence for installed circuit plugins. One installed version per plugin id.
const DB_NAME = 'chipdock-circuit-plugins';
const DB_VERSION = 1;
const STORE = 'plugins';

let dbPromise = null;

function indexedDb() {
  if (!globalThis.indexedDB) throw Error('当前浏览器不支持 IndexedDB，无法保存插件。');
  return globalThis.indexedDB;
}

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDb().open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, {keyPath: 'id'});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || Error('无法打开插件数据库。'));
    request.onblocked = () => reject(Error('插件数据库被其他窗口占用，请关闭其他页面后重试。'));
  }).catch((error) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || Error('插件数据库操作失败。'));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || Error('插件数据库事务失败。'));
    transaction.onabort = () => reject(transaction.error || Error('插件数据库事务已取消。'));
  });
}

export async function listPlugins() {
  const db = await openDb();
  const transaction = db.transaction(STORE, 'readonly');
  const records = await requestResult(transaction.objectStore(STORE).getAll());
  return records.sort((a, b) => String(a.manifest?.name || a.id).localeCompare(String(b.manifest?.name || b.id), 'zh-CN'));
}

export async function getPlugin(id) {
  const db = await openDb();
  const transaction = db.transaction(STORE, 'readonly');
  return (await requestResult(transaction.objectStore(STORE).get(id))) || null;
}

export async function putPlugin({manifest, source, readme = '', sha256, enabled = false}) {
  if (!manifest?.id || typeof source !== 'string' || !source.trim()) throw Error('插件记录不完整。');
  const db = await openDb();
  const transaction = db.transaction(STORE, 'readwrite');
  const store = transaction.objectStore(STORE);
  const existing = await requestResult(store.get(manifest.id));
  const record = {
    id: manifest.id,
    manifest,
    source,
    readme,
    sha256,
    installedAt: new Date().toISOString(),
    enabled: existing ? false : Boolean(enabled),
  };
  store.put(record);
  await transactionDone(transaction);
  return record;
}

export async function setPluginEnabled(id, enabled) {
  const db = await openDb();
  const transaction = db.transaction(STORE, 'readwrite');
  const store = transaction.objectStore(STORE);
  const existing = await requestResult(store.get(id));
  if (!existing) throw Error('插件不存在。');
  store.put({...existing, enabled: Boolean(enabled)});
  await transactionDone(transaction);
  return Boolean(enabled);
}

export async function deletePlugin(id) {
  const db = await openDb();
  const transaction = db.transaction(STORE, 'readwrite');
  transaction.objectStore(STORE).delete(id);
  await transactionDone(transaction);
}
