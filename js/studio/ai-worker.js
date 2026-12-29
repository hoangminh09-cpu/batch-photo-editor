/** Talks to one model worker, one question at a time. Pending requests reject with STOPPED when `signal` aborts. */
export function openWorker(url, signal, onDownload) {
  const worker = new Worker(url, { type: 'module' });
  return {
    close: () => worker.terminate(),
    request: (message, transfer = []) =>
      new Promise((ok, fail) => {
        const stopped = () => fail(new Error('STOPPED'));
        if (signal.aborted) return stopped();
        signal.addEventListener('abort', stopped, { once: true });
        const settle = (fn, v) => {
          signal.removeEventListener('abort', stopped);
          fn(v);
        };
        worker.onmessage = ({ data }) => {
          if (data.progress !== undefined) onDownload?.(data.progress);
          else if (data.error) settle(fail, new Error(data.error));
          else settle(ok, data);
        };
        worker.onerror = (e) => settle(fail, new Error(e.message || 'WORKER'));
        return worker.postMessage(message, transfer);
      }),
  };
}
