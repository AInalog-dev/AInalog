const TRANSIENT_MODULE_RE = /failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|load failed|networkerror|failed to fetch/i;

export function isTransientModuleError(error) {
  return TRANSIENT_MODULE_RE.test(String(error?.message || error || ''));
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Retry dynamic ES module imports on transient network/CDN hiccups.
 * Attempt 0 uses the statically-analyzable literal loader so build tools stamp `?v=<rev>`.
 * Subsequent retries append a unique cache-busting query param so browsers bypass poisoned fetches.
 */
export async function importWithRetry(loadPrimary, fallbackUrl, {
  retries = 2,
  baseDelayMs = 350,
  onRetry = null,
  importImpl = null,
} = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      if (attempt === 0) return await loadPrimary();
      const url = new URL(String(fallbackUrl));
      url.searchParams.set('_retry', `${attempt}_${Date.now()}`);
      return await (importImpl ? importImpl(url.href) : import(url.href));
    } catch (error) {
      lastError = error;
      if (attempt >= retries || !isTransientModuleError(error)) throw error;
      onRetry?.(attempt + 1, error);
      await delay(baseDelayMs * (attempt + 1));
    }
  }
  throw lastError;
}

export async function fetchWithRetry(url, init = {}, {
  retries = 2,
  baseDelayMs = 300,
  fetchImpl = fetch,
} = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const target = attempt === 0 ? url : (() => {
        const u = new URL(String(url));
        u.searchParams.set('_retry', `${attempt}_${Date.now()}`);
        return u;
      })();
      const response = await fetchImpl(target, init);
      if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429)) {
        return response;
      }
      if (attempt >= retries) return response;
      await delay(baseDelayMs * (attempt + 1));
    } catch (error) {
      lastError = error;
      if (attempt >= retries) throw error;
      await delay(baseDelayMs * (attempt + 1));
    }
  }
  throw lastError;
}
