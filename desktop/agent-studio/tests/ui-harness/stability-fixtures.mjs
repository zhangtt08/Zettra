import { stub as base } from './fixtures.mjs';

export const stub = base + String.raw`
(() => {
  const invoke = window.__TAURI__.core.invoke;
  const timeout = window.setTimeout.bind(window), clear = window.clearTimeout.bind(window);
  const polls = new Map(); let nextPoll = -1, hidden = false;
  window.setTimeout = (callback, delay, ...args) => {
    if (delay === 700 || delay === 1400) { const id = nextPoll--; polls.set(id, { delay, run: () => callback(...args) }); return id; }
    return timeout(callback, delay, ...args);
  };
  window.clearTimeout = (id) => { if (!polls.delete(id)) clear(id); };
  window.__pendingPolls = () => polls.size;
  window.__pollDelay = () => polls.values().next().value?.delay;
  window.__advancePoll = async () => { const next = polls.entries().next().value; if (!next) return false; polls.delete(next[0]); await next[1].run(); return true; };
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  window.__setHidden = (value) => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
  window.__stabilityReads = 0;
  window.__stabilityDelta = '';
  const turns = Array.from({ length: 100 }, (_, i) => [
    { id: 'u-' + i, role: 'user', status: 'handled', items: [{ type: 'text', text: '历史问题 ' + i }] },
    { id: 'a-' + i, role: 'assistant', userTurnId: 'u-' + i, finished: i < 99, agent: { name: 'Codex' }, items: [{ type: 'text', text: '## 历史回复 ' + i + '\n\n' + '稳定的历史文字。'.repeat(160) }] },
  ]).flat();
  turns.at(-1).items.push({ type: 'tool_call', toolCallId: 'check-layout', title: '检查对话排版', status: 'in_progress' });
  window.__TAURI__.core.invoke = async (command, args) => {
    if (command === 'runtime_request') {
      if (args.action === 'projects') return new Promise((resolve, reject) => { window.__releaseProjects = () => reject(new Error('project read failed fixture')); });
      if (args.action === 'chatCatalog') {
        const rows = await invoke(command, args);
        return rows.map((row) => ({ ...row, models: [{ id: row.id + '-model', name: row.name + ' 模型' }] }));
      }
      if (args.action === 'chatList') {
        if (window.__stabilityListFailure) throw new Error('synthetic history read failure');
        const rows = await invoke(command, args);
        return rows.map((row) => row.id === 'sess-1' && window.__stabilityHistoryTitle ? { ...row, title: window.__stabilityHistoryTitle } : row);
      }
      if (args.action === 'chatRead') {
        window.__stabilityReads++;
        if (window.__holdStabilityRead) await new Promise((resolve) => { window.__releaseStabilityRead = resolve; });
        const copy = structuredClone(turns);
        copy.at(-1).items[0].text += window.__stabilityDelta;
        if (window.__stabilityToolStatus) copy.at(-1).items[1].status = window.__stabilityToolStatus;
        if (window.__stabilityToolFailure) copy.at(-1).items.push({ type: 'tool_call', toolCallId: 'failed-layout', title: '无法读取文件', status: 'failed' });
        return { meta: { id: 'sess-1', configId: 'cfg-1', title: '长对话', status: { type: 'running' } }, turns: copy, count: copy.length };
      }
      if (args.action === 'chatSend' && window.__holdStabilitySend) await new Promise((resolve) => { window.__releaseStabilitySend = resolve; });
    }
    return invoke(command, args);
  };
})();`;

export const test = String.raw`
(() => {
  const results = [], errors = [], metrics = {};
  addEventListener('error', (event) => errors.push(event.message));
  addEventListener('unhandledrejection', (event) => errors.push(String(event.reason)));
  const waitFor = async (check, label) => {
    const end = Date.now() + 8000;
    while (Date.now() < end) { if (check()) return; await new Promise((r) => setTimeout(r, 60)); }
    throw new Error('timeout: ' + label);
  };
  const assert = (value, label) => { if (!value) throw new Error(label); results.push(label); };
  const afterTask = () => new Promise((resolve) => { const channel = new MessageChannel(); channel.port1.onmessage = () => { channel.port1.close(); channel.port2.close(); resolve(); }; channel.port2.postMessage(null); });
  addEventListener('load', async () => {
    try {
      await window.AgentStudioRuntime.ensureReady();
      await waitFor(() => document.querySelector('#agent-picker').value === 'cfg-1', 'catalog loads independently of project read');
      await waitFor(() => document.querySelector('[data-session="sess-1"]'), 'history loads independently of project read');
      assert(window.AgentStudioRuntime.ready, 'slow project metadata does not delay engine readiness, Agent selection or history');
      window.__releaseProjects();
      await new Promise((r) => setTimeout(r, 80));
      assert(window.AgentStudioRuntime.ready && document.documentElement.dataset.runtimeState === 'ready', 'failed project metadata never relabels a running engine as failed');
      document.querySelector('[data-session="sess-1"]').click();
      await waitFor(() => document.querySelectorAll('.message.assistant').length === 100, 'long conversation renders');
      await afterTask();
      const first = document.querySelector('.message.assistant'), pickerOption = document.querySelector('#agent-picker option');
      const selection = window.getSelection(), range = document.createRange();
      range.selectNodeContents(first.querySelector('.markdown p')); selection.removeAllRanges(); selection.addRange(range);
      const scroller = document.querySelector('#conversation-view'); scroller.scrollTop = 100;
      const selected = selection.toString(), reads = window.__stabilityReads;
      let replacements = 0;
      let composerWrites = 0;
      const observer = new MutationObserver((records) => { replacements += records.filter((row) => row.type === 'childList').reduce((n, row) => n + row.removedNodes.length, 0); });
      observer.observe(document.querySelector('#messages'), { childList: true, subtree: true });
      const composerObserver = new MutationObserver((records) => { composerWrites += records.length; });
      composerObserver.observe(document.querySelector('#action-button'), { childList: true });
      await window.__advancePoll(); await window.__advancePoll(); await afterTask();
      assert(window.__stabilityReads === reads + 2, 'two explicit poll completions use a controlled scheduler');
      metrics.visibleTurns = 200; metrics.unchangedPolls = 2; metrics.removedNodesDuringUnchangedPolls = replacements;
      metrics.unchangedComposerWrites = composerWrites;
      metrics.unchangedPollIntervalMs = window.__pollDelay();
      assert(replacements === 0, 'two unchanged polls of 200 turns perform zero message DOM replacements');
      assert(composerWrites === 0 && window.__pollDelay() === 1400, 'unchanged reads do not redraw the composer and back off to one slower poll');
      composerObserver.disconnect();
      assert(first === document.querySelector('.message.assistant') && pickerOption === document.querySelector('#agent-picker option'), 'unchanged polls preserve history nodes and native selector options');
      assert(selection.toString() === selected && Math.abs(scroller.scrollTop - 100) < 2, 'polling preserves text selection and scroll position while reading history');
      window.__stabilityDelta = '\n\n新增流式文字';
      await window.__advancePoll();
      await waitFor(() => document.querySelector('#messages').textContent.includes('新增流式文字'), 'streamed response updates');
      assert(window.__pollDelay() === 700, 'new reply content restores the normal polling frequency');
      assert(first === document.querySelector('.message.assistant') && selection.toString() === selected && Math.abs(scroller.scrollTop - 100) < 2, 'stream updates only changed content without replacing earlier replies or jumping to the bottom');
      observer.disconnect();
      const activeTools = document.querySelector('[data-tool-turn="a-99"]');
      const activitySummary = activeTools.querySelector('summary');
      assert(!activeTools.open && activitySummary.textContent.includes('检查对话排版') && activitySummary.textContent.includes('执行中'), 'running tool activity is readable while its details are closed');
      window.__stabilityToolFailure = true;
      await window.__advancePoll(); await afterTask();
      const mixedSummary = document.querySelector('[data-tool-turn="a-99"] > summary');
      assert(mixedSummary.querySelector('[data-status="in_progress"]').textContent === '执行中' &&
        mixedSummary.querySelector('[data-status="failed"]').textContent === '1 项失败' &&
        mixedSummary.querySelector('.tool-current').textContent === '检查对话排版', 'a closed tool group exposes the current action and failure separately');
      mixedSummary.click(); mixedSummary.focus({ preventScroll:true });
      window.__stabilityToolStatus = 'completed';
      await window.__advancePoll(); await afterTask();
      const updatedTools = document.querySelector('[data-tool-turn="a-99"]');
      assert(updatedTools.open && document.activeElement === updatedTools.querySelector('summary') && updatedTools.querySelector('li').textContent.includes('已完成'), 'a tool status update preserves its expanded state and keyboard focus');
      const beforeSettings = window.__stabilityReads;
      window.AgentStudioRuntime.open('general'); await afterTask();
      await window.__advancePoll(); await window.__advancePoll(); await afterTask();
      metrics.settingsHiddenReads = window.__stabilityReads - beforeSettings;
      assert(metrics.settingsHiddenReads === 0 && window.__pendingPolls() === 0, 'settings pause conversation reads and leave no reply timer');
      window.AgentStudioRuntime.close(); await afterTask();
      assert(window.__stabilityReads === beforeSettings + 1 && window.__pendingPolls() === 1, 'returning to the conversation immediately reads once and resumes one timer');
      const beforeHidden = window.__stabilityReads;
      window.__setHidden(true); await afterTask();
      await window.__advancePoll(); await window.__advancePoll();
      metrics.documentHiddenReads = window.__stabilityReads - beforeHidden;
      assert(metrics.documentHiddenReads === 0 && window.__pendingPolls() === 0 && window.AgentStudioRuntime.ready, 'hidden renderer stops view reads while the execution engine stays ready');
      window.__stabilityDelta = '\n\n后台完成的新文字';
      window.__setHidden(false); await afterTask();
      assert(window.__stabilityReads === beforeHidden + 1 && document.querySelector('#messages').textContent.includes('后台完成的新文字'), 'visibility restoration immediately catches up without user input');
      window.__holdStabilityRead = true;
      const beforePending = window.__stabilityReads, pending = window.__advancePoll(); await afterTask();
      window.__setHidden(true); window.__setHidden(false); await afterTask();
      assert(window.__stabilityReads === beforePending + 1, 'visibility changes never overlap a pending reply read');
      window.__holdStabilityRead = false; window.__releaseStabilityRead(); await pending; await afterTask();
      assert(window.__pendingPolls() === 1, 'a pending read returns to exactly one scheduled successor');
      window.__holdStabilityRead = true;
      const hiddenDelivery = window.__advancePoll(); await afterTask();
      window.__setHidden(true); await afterTask();
      window.__stabilityDelta = '\n\n不可见期间到达的回复';
      window.__holdStabilityRead = false; window.__releaseStabilityRead(); await hiddenDelivery; await afterTask();
      assert(window.__pendingPolls() === 0 && !document.querySelector('#messages').textContent.includes('不可见期间到达的回复'), 'an in-flight hidden reply updates state without rendering or scheduling more reads');
      window.__setHidden(false); await afterTask();
      assert(document.querySelector('#messages').textContent.includes('不可见期间到达的回复'), 'returning presents a reply that arrived while hidden');

      window.AgentStudioSessionState.togglePin('sess-1');
      const list = document.querySelector('#recent-list'), card = list.querySelector('[data-session="sess-1"]');
      let sidebarRemoved = 0;
      const sidebarObserver = new MutationObserver((records) => { sidebarRemoved += records.reduce((n, row) => n + row.removedNodes.length, 0); });
      sidebarObserver.observe(list, { childList: true, subtree: true });
      const heading = list.querySelector('.history-heading'); heading.click(); heading.focus();
      for (let i = 0; i < 3; i++) { document.querySelector('#refresh-sessions').click(); await afterTask(); }
      metrics.unchangedSidebarRemovedNodes = sidebarRemoved;
      assert(sidebarRemoved === 0 && list.querySelector('[data-session="sess-1"]') === card && document.activeElement === heading, 'three unchanged history refreshes preserve sidebar nodes and keyboard focus');
      assert(heading.getAttribute('aria-expanded') === 'false' && heading.nextElementSibling.hidden, 'history refresh preserves the collapsed group');
      sidebarObserver.disconnect();
      window.__stabilityListFailure = true; document.querySelector('#refresh-sessions').click(); await afterTask();
      assert(list.querySelector('[data-session="sess-1"]') === card && document.querySelector('#toast').textContent.includes('对话列表暂时无法读取'), 'history read failure preserves existing conversations and gives retry feedback');
      window.__stabilityListFailure = false; window.__stabilityHistoryTitle = '更新后的合成会话';
      document.querySelector('#refresh-sessions').click(); await afterTask();
      const updatedHeading = list.querySelector('.history-heading');
      assert(list.querySelector('[data-session="sess-1"]').title === '更新后的合成会话' && document.activeElement === updatedHeading && updatedHeading.getAttribute('aria-expanded') === 'false', 'changed metadata updates while retaining group collapse and keyboard focus');
      updatedHeading.click();
      const search = document.querySelector('#recent-search'); search.value = 'no-matching-conversation'; search.dispatchEvent(new Event('input', { bubbles: true }));
      assert(list.textContent.includes('没有匹配的对话'), 'a filtered empty result is distinguished from an empty conversation history');
      search.value = ''; search.dispatchEvent(new Event('input', { bubbles: true }));
      const prompt = document.querySelector('#prompt'); prompt.value = '中文候选草稿'; prompt.focus();
      for (const details of [{ isComposing: true }, { keyCode: 229 }]) {
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...details });
        prompt.dispatchEvent(event); await afterTask();
        assert(!event.defaultPrevented && prompt.value === '中文候选草稿', 'composition Enter belongs to the IME and preserves the draft: ' + JSON.stringify(details));
      }
      prompt.value = '/'; prompt.dispatchEvent(new Event('input', { bubbles: true }));
      await waitFor(() => !document.querySelector('#command-menu').hidden, 'command menu opens');
      const composition = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
      prompt.dispatchEvent(composition); await afterTask();
      assert(!composition.defaultPrevented && prompt.value === '/' && !document.querySelector('#command-menu').hidden, 'the command menu does not consume composition confirmation');
      prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); prompt.value = '';
      document.querySelector('#new-chat').click();
      assert(document.querySelector('#home-view').hidden === false, 'long conversation remains interruptible through new chat');
      assert(document.querySelector('#messages').childElementCount === 0, 'leaving the conversation releases all message DOM');
      window.__holdStabilitySend = true;
      prompt.value = '切页期间仍然接收的合成请求'; prompt.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#composer-form').requestSubmit();
      await waitFor(() => window.__releaseStabilitySend, 'send waits for acceptance');
      window.__setHidden(true); await afterTask();
      window.__holdStabilitySend = false; window.__releaseStabilitySend(); await afterTask();
      window.__setHidden(false); await afterTask();
      assert(document.querySelector('#messages').textContent.includes('历史回复') && prompt.value === '', 'visibility does not retire a pending send or discard its accepted reply reader');
      document.querySelector('#new-chat').click();
      const { renderMarkdown } = await import('/message-renderer.js');
      const { default: purifier } = await import('/vendor/dompurify.js');
      const sanitize = purifier.sanitize; let parses = 0;
      purifier.sanitize = (...args) => { parses++; return sanitize(...args); };
      try {
        renderMarkdown('CACHE_SENTINEL', 'cache-sentinel');
        let html;
        for (let i = 0; i < 160; i++) html = renderMarkdown('stream-' + i + 'x'.repeat(16000), 'same-stream');
        assert(html.includes('stream-159') && !html.includes('stream-158'), 'a stable streaming cache key always returns its latest content');
        const beforeHit = parses; renderMarkdown('CACHE_SENTINEL', 'cache-sentinel');
        assert(parses === beforeHit, '160 streaming versions replace one cache entry instead of evicting unrelated content');
        for (let i = 0; i < 10; i++) renderMarkdown('budget-' + i + 'x'.repeat(150000), 'budget-' + i);
        const beforeEviction = parses; renderMarkdown('CACHE_SENTINEL', 'cache-sentinel');
        assert(parses === beforeEviction + 1, 'the cache evicts old content at its character budget even below 128 entries');
      } finally { purifier.sanitize = sanitize; }
      document.documentElement.dataset.uiTest = JSON.stringify({ ok: true, results, errors, metrics });
    } catch (error) { document.documentElement.dataset.uiTest = JSON.stringify({ ok: false, error: String(error), results, errors, metrics }); }
  });
})();`;
