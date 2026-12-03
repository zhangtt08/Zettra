import { stub as base } from './fixtures.mjs';

export const stub = base + String.raw`
(() => {
  const invoke = window.__TAURI__.core.invoke;
  const trace = window.__firstReply = { reads: 0, concurrent: 0, maxConcurrent: 0 };
  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  let submitted;
  window.__TAURI__.core.invoke = async (command, args) => {
    if (command === 'runtime_request' && args.action === 'chatRefresh' && trace.needsLogin) {
      return { authRequired: true, models: [], modes: [] };
    }
    if (command === 'runtime_request' && args.action === 'chatSend') {
      submitted = args.payload;
      trace.sends = (trace.sends || 0) + 1;
      if (trace.lost) throw new Error('Synthetic missing receipt');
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
        if (trace.lost && !trace.committed) return { meta:{ status:{type:'idle'} }, turns:[
          {id:'different-user', role:'user', items:[]}, {id:'different-reply', role:'assistant', userTurnId:'different-user', finished:true, items:[]}
        ] };
        const elapsed = trace.lost ? 2500 : performance.now() - trace.sent;
        if (trace.reads === 1 && elapsed < 350) throw new Error('synthetic session not yet committed');
        const user = { id: submitted.turnId, role: 'user', status: elapsed < 350 ? 'prepared' : 'handled',
          items: [{ type: 'text', text: submitted.text }] };
        const reply = { id:'synthetic-early-reply', role:'assistant', userTurnId:submitted.turnId, finished:elapsed >= 1800,
          agent:{name:'Codex'}, items:[{type:'text',text:'合成首段回复'}] };
        const turns = elapsed < 350 ? [user] : [user, reply];
        return { meta: { id: submitted.sessionId, status: { type: elapsed < 350 || reply.finished ? 'idle' : 'running' } }, turns };
      } finally { trace.concurrent--; }
    }
    if (trace.removedAgent && command === 'runtime_request' && args.action === 'chatRead' && args.payload?.sessionId === 'sess-1') {
      return { meta:{ id:'sess-1', title:'已移除 Agent 的对话', configId:'retired-agent', status:{type:'idle'} },
        turns:[{ id:'prior-reply', role:'assistant', finished:true, items:[{type:'text', text:'仍可读取的历史回复'}] }] };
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
      const prompt = document.querySelector('#prompt');
      const submit = () => document.querySelector('#composer-form').requestSubmit();
      trace.lost = true;
      prompt.value = '回执丢失';
      submit();
      await wait(() => document.querySelector('[data-check-receipt]:not(:disabled)'));
      if (prompt.value !== '回执丢失' || trace.sends !== 2) throw Error('Unknown delivery did not preserve the draft');
      prompt.value = '新的草稿';
      trace.committed = true;
      document.querySelector('[data-check-receipt]').click();
      await wait(() => !document.querySelector('[data-check-receipt]') && document.querySelector('#action-button').dataset.mode === 'send');
      if (prompt.value !== '新的草稿' || trace.sends !== 2) throw Error('Receipt reconciliation changed a newer draft or replayed a send');
      prompt.value = '立即核对';
      submit();
      await wait(() => trace.sends === 3 && !prompt.value && document.querySelector('#action-button').dataset.mode === 'send' &&
        document.querySelector('#messages .message.user')?.textContent.includes('立即核对'));
      results.push('unrelated history leaves the original draft available for reconciliation',
        'manual receipt checks preserve newer drafts and issue no sends',
        'a lost acknowledgement with committed history recovers automatically');
      const picker = document.querySelector('#agent-picker'), currentAgent = picker.value;
      const refresh = document.querySelector('#refresh-models');
      const option = () => [...picker.options].find(option => option.value === currentAgent);
      await wait(() => currentAgent && !refresh.disabled);
      trace.needsLogin = true;
      refresh.click();
      await wait(() => option()?.disabled && !document.querySelector('#composer-connect').hidden && !refresh.disabled);
      prompt.value = '需要先登录的草稿';
      submit();
      await wait(() => document.querySelector('#toast').textContent.includes('登录当前 Agent'));
      if (trace.sends !== 3 || prompt.value !== '需要先登录的草稿' || picker.value !== currentAgent)
        throw Error('Logged-out Agent did not block submission while preserving the draft and selection');
      results.push('confirmed authentication blocks sends and exposes a sign-in path without switching Agents');
      trace.needsLogin = false;
      refresh.click();
      await wait(() => !option()?.disabled && document.querySelector('#composer-connect').hidden && !refresh.disabled);
      if (trace.sends !== 3 || prompt.value !== '需要先登录的草稿') throw Error('A refreshed login replayed or cleared the draft');
      results.push('a successful refresh unblocks the same Agent without replaying a draft');
      trace.removedAgent = true;
      await wait(() => document.querySelector('[data-session="sess-1"]'));
      document.querySelector('[data-session="sess-1"]').click();
      await wait(() => document.querySelector('#messages').textContent.includes('仍可读取的历史回复'));
      if (!document.querySelector('#agent-picker [value="retired-agent"]:disabled') ||
          !document.querySelector('.error-note')?.textContent.includes('原 Agent 未连接')) throw Error('Removed Agent history or warning is missing');
      results.push('history remains readable when its saved Agent configuration is gone');
      document.documentElement.dataset.uiTest = JSON.stringify({ ok:true, results, errors, metrics });
    } catch (error) {
      document.documentElement.dataset.uiTest = JSON.stringify({ ok:false, results, errors, error:String(error) });
    }
  });
})();`;
