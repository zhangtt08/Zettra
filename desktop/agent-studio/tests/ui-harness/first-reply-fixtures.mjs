import { stub as base } from './fixtures.mjs';

export const stub = base + String.raw`
(() => {
  const invoke = window.__TAURI__.core.invoke;
  const trace = window.__firstReply = { reads: 0, concurrent: 0, maxConcurrent: 0 };
  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  let submitted;
  window.__TAURI__.core.invoke = async (command, args) => {
    if (command === 'runtime_request' && args.action === 'chatSend') {
      submitted = args.payload;
      trace.sent = performance.now();
      await sleep(1300);
      trace.receipt = performance.now();
      return { ok: true };
    }
    if (command === 'runtime_request' && args.action === 'chatRead' && args.payload?.sessionId === submitted?.sessionId) {
      trace.reads++;
      trace.maxConcurrent = Math.max(trace.maxConcurrent, ++trace.concurrent);
      try {
        await sleep(18);
        const elapsed = performance.now() - trace.sent;
        if (trace.reads === 1 && elapsed < 350) throw new Error('synthetic session not yet committed');
        const user = { id: submitted.turnId, role: 'user', status: elapsed < 350 ? 'prepared' : 'handled',
          items: [{ type: 'text', text: submitted.text }] };
        const reply = { id:'synthetic-early-reply', role:'assistant', userTurnId:submitted.turnId, finished:elapsed >= 1800,
          agent:{name:'Codex'}, items:[{type:'text',text:'合成首段回复'}] };
        const turns = elapsed < 350 ? [user] : [user, reply];
        return { meta: { id: submitted.sessionId, status: { type: elapsed < 350 || reply.finished ? 'idle' : 'running' } }, turns };
      } finally { trace.concurrent--; }
    }
    return invoke(command, args);
  };
})();`;

export const test = String.raw`
(() => {
  const errors = [], results = [];
  addEventListener('error', (event) => errors.push(event.message));
  addEventListener('unhandledrejection', (event) => errors.push(String(event.reason)));
  const wait = async (check) => {
    const until = performance.now() + 7000;
    while (!check()) {
      if (performance.now() > until) throw Error('First reply fixture timed out');
      await new Promise(resolve => setTimeout(resolve, 15));
    }
  };
  addEventListener('load', async () => {
    try {
      await window.AgentStudioRuntime.ensureReady();
      await wait(() => document.querySelector('#agent-picker').value);
      const trace = window.__firstReply;
      document.querySelector('#prompt').value = '首段响应验收';
      const click = performance.now();
      document.querySelector('#composer-form').requestSubmit();
      await wait(() => trace.sent);
      const feedback = document.querySelector('.pending-prompt')?.textContent === '首段响应验收' &&
        document.querySelector('#session-state').textContent === '正在提交';
      await wait(() => document.querySelector('#messages .message.assistant .markdown')?.textContent.includes('合成首段回复'));
      const paint = performance.now();
      const beforeReceipt = trace.receipt === undefined;
      await wait(() => trace.receipt && document.querySelector('#action-button').dataset.mode === 'send');
      const metrics = { feedback, beforeReceipt, submitMs: Math.round(trace.sent - click),
        firstReplyMs: Math.round(paint - click), receiptMs: Math.round(trace.receipt - click), reads:trace.reads, maxConcurrent:trace.maxConcurrent };
      if (!feedback || !beforeReceipt || trace.maxConcurrent !== 1) throw Error(JSON.stringify(metrics));
      results.push('the submitted text appears immediately and a correlated reply paints before a delayed receipt',
        'early missing or prepared history does not fail or finish the send',
        'one reader remains in flight and the confirmed turn finishes normally');
      document.documentElement.dataset.uiTest = JSON.stringify({ ok:true, results, errors, metrics });
    } catch (error) {
      document.documentElement.dataset.uiTest = JSON.stringify({ ok:false, results, errors, error:String(error) });
    }
  });
})();`;
