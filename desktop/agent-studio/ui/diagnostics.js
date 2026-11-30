// Record locations only: exception messages and stacks can contain private inputs.
(() => {
  let remaining = 16;
  function record(kind, filename, line, column) {
    if (remaining-- <= 0) return;
    const file = String(filename || '').split('/').pop();
    const known = ['app.js','desktop.js','runtime-ui.js','commands-ui.js','attachments-ui.js','message-renderer.js','collaboration-ui.js','review-ui.js','parallel-ui.js','project-context-ui.js','notice.js','diagnostics.js','marked.js','dompurify.js'];
    const payload = { kind, file: known.includes(file) ? file : 'unknown', line: Math.min(1000000, Math.max(0, Number(line) || 0)), column: Math.min(1000000, Math.max(0, Number(column) || 0)) };
    void window.__TAURI__?.core.invoke('desktop_action', { action: 'rendererError', payload }).catch(() => {});
  }
  addEventListener('error', (event) => record('error', event.filename, event.lineno, event.colno));
  addEventListener('unhandledrejection', (event) => {
    const frame = /([\w-]+\.js):(\d+):(\d+)/.exec(String(event.reason?.stack || ''));
    record('rejection', frame?.[1], frame?.[2], frame?.[3]);
  });
})();
