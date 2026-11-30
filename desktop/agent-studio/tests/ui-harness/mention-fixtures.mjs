export { stub } from "./fixtures.mjs";

export const test = String.raw`
(() => {
  const results = [], errors = [];
  const $ = (selector) => document.querySelector(selector);
  const assert = (ok, description) => { if (!ok) throw Error(description); results.push(description); };
  const wait = async (condition) => {
    const end = Date.now() + 8000;
    while (!condition()) {
      if (Date.now() > end) throw Error('Composer routing fixture timed out');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  addEventListener('error', event => errors.push(event.message));
  addEventListener('unhandledrejection', event => errors.push(String(event.reason)));
  addEventListener('load', async () => {
    try {
      const { agentMentions, parseAssignedPrompt, mentionQuery } = await import('/agent-mentions.js');
      const directory = agentMentions([
        { id:'a', name:'DeepSeek Harness', supported:true },
        { id:'b', name:'DeepSeek Harness (Magpie)', supported:true, viaMagpie:true, models:[{id:'r'}] },
        { id:'c', name:'Codex', supported:true },
      ]);
      assert(parseAssignedPrompt('@DeepSeek Harness 检查', directory).error.includes('同名'), 'a same-name mention requires the specific connection');
      assert(parseAssignedPrompt('@DeepSeek Harness · Magpie：核对', directory).configId === 'b', 'the full mention resolves its exact connection');
      const inactiveGateway = agentMentions([{ id:'a', name:'DeepSeek Harness', supported:true },
        { id:'b', name:'DeepSeek Harness (Magpie)', supported:true, viaMagpie:true, models:[] }]);
      assert(inactiveGateway.length === 1 && parseAssignedPrompt('@DeepSeek Harness 核对', inactiveGateway).configId === 'a',
        'a gateway without models does not duplicate the usable mention');
      const line = '@Codex 保存邮箱 dev@example.com\n~~~js\n@decorator\n~~~';
      assert(parseAssignedPrompt(line, directory).text.includes('@decorator') &&
        !mentionQuery('正文 @Codex', 9) && parseAssignedPrompt('请核对 dev@example.com', directory).text.includes('@example.com'),
        'literal email, inline mentions and fenced code are kept as message content');
      assert(parseAssignedPrompt('@不存在 请检查', directory).error && parseAssignedPrompt('@Codex', directory).error,
        'unknown Agent names and empty instructions never fall through');
      await window.AgentStudioRuntime.ensureReady();
      await wait(() => $('#agent-picker [value="cfg-2"]'));
      const prompt = $('#prompt'), form = $('#composer-form'), menu = $('#command-menu');
      const type = (text) => { prompt.value = text; prompt.focus(); prompt.setSelectionRange(text.length,text.length); prompt.dispatchEvent(new Event('input',{bubbles:true})); };
      const actions = () => window.__calls.filter((row) => row.action === 'chatSend' || row.action === 'collaboration' && row.payload?.action === 'start');
      assert($('#composer-mode-row').hidden, 'the default composer has no collaboration control row');
      type('保留当前草稿');
      $('#commands-open').click();
      assert(menu.dataset.kind === 'actions' && !!menu.querySelector('[data-compose-action="relay"]') &&
        !!menu.querySelector('[data-compose-action="parallel"]') && prompt.value === '保留当前草稿', 'the + menu groups existing task actions and preserves the draft');
      menu.querySelector('[data-compose-action="mention"]').click();
      assert(prompt.value.startsWith('@ ') && prompt.selectionStart === 1, 'the + action puts the destination before an existing draft');
      type('@Qod');
      await wait(() => menu.dataset.kind === 'agents' && menu.querySelector('button')?.textContent.includes('Qoder'));
      prompt.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true,cancelable:true}));
      assert(prompt.value === '@Qoder CN ' && menu.hidden && !actions().length, 'the first Enter picks a mention without sending anything');
      type('@Qoder CN 检查交付目录');
      form.requestSubmit();
      await wait(() => actions().some(row => row.action === 'chatSend'));
      const sent = actions().find(row => row.action === 'chatSend').payload;
      assert(sent.configId === 'cfg-2' && sent.text === '检查交付目录', 'one mention targets the named connection through chatSend');
      $('#new-chat').click();
      type('@Codex 梳理目录\n@Qoder CN 复核结果\n并列出遗漏');
      form.requestSubmit();
      await wait(() => actions().some(row => row.action === 'collaboration'));
      const relay = actions().find(row => row.action === 'collaboration').payload;
      assert(!relay.leadId && relay.steps.length === 2 && relay.steps[0].configId === 'cfg-1' &&
        relay.steps[1].configId === 'cfg-2' && relay.steps[1].instruction === '复核结果\n并列出遗漏',
        'multiple mentions reach the existing relay as explicit ordered steps');
      await wait(() => !$('#collaboration-page').hidden);
      $('#new-chat').click();
      const count = actions().length;
      type('@不存在 请检查');
      form.requestSubmit();
      await wait(() => $('#toast').textContent.includes('找不到'));
      assert(actions().length === count && prompt.value === '@不存在 请检查', 'an unresolved destination retains the draft and triggers no engine dispatch');
      document.documentElement.dataset.uiTest = JSON.stringify({ok:true, results, errors});
    } catch (error) {
      document.documentElement.dataset.uiTest = JSON.stringify({ok:false, results, errors, error:String(error)});
    }
  });
})();`;
