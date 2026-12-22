// Calls to a shell that must take effect in the order they were made, such as the desktop's native menu
// states: Tauri's invokes may reach the app in another order than they were sent, and the page may set
// one item twice in a task (choosing a pane while the side panel is hidden unchecks it as the panel
// comes back, then checks it). Each call waits for the one before it; a call for a key that is still
// waiting is replaced by the later one, so only the last state of each key is sent.

/**
 * A function `(key, args)` that sends `send(args)` after every call made before it has finished,
 * the last args of each key only. A call that fails is let go: the next one is sent all the same.
 */
export function inOrder(send) {
  const waiting = new Map();
  let running = false;
  return (key, args) => {
    waiting.set(key, args);
    if (running) return;
    running = true;
    void (async () => {
      try {
        for (let next = waiting.entries().next(); !next.done; next = waiting.entries().next()) {
          const [k, a] = next.value;
          waiting.delete(k);
          try {
            await send(a);
          } catch {
            // the state of one item; the others are still sent
          }
        }
      } finally {
        running = false;
      }
    })();
  };
}
