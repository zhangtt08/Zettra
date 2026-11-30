import { stub as base } from './fixtures.mjs';

export const stub = base + String.raw`
(() => {
  const invoke = window.__TAURI__.core.invoke;
  let elapsed = 0, installed = false, announced = false, hidden = false, gatewayHasModels = false;
  const now = Date.now.bind(Date);
  Date.now = () => now() + elapsed;
  const old = { models: [{ id: 'cached-old', name: 'Last known model' }], fetchedAt: Date.now(),
    controls: { options: [{ category: 'model', currentValue: 'cached-old' }] } };
  localStorage.setItem('zettra-agent-snapshot-v1', JSON.stringify([{ id: 'cfg-1', name: 'Codex', agentType: 'codex', supported: true, ...old }]));
  window.__savedCapabilities = { 'cfg-1': old };
  window.__nextNativeCatalog = true;
  let startingDirectory = true, firstDiscovery = true;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  window.__advanceAgentDiscovery = (ms = 61000) => {
    elapsed += ms;
    window.dispatchEvent(new Event('focus'));
  };
  window.__setDiscoveryHidden = (value) => {
    hidden = value;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  window.__installAgent = () => { installed = true; };
  window.__enableGatewayModels = () => { gatewayHasModels = true; };
  window.__TAURI__.core.invoke = async (command, args) => {
    if (command === 'desktop_action' && args.action === 'visibility') return { visible: !hidden, automaticAgentDiscovery: true };
    if (command === 'runtime_request' && args.action === 'chatDiscoverAgents') {
      window.__calls.push({ action: args.action, payload: args.payload });
      const added = installed && !announced ? ['installed-zcode'] : [];
      announced ||= installed;
      if (firstDiscovery) {
        firstDiscovery = false;
        await new Promise(resolve => { window.__releaseStartupDiscovery = resolve; });
      }
      return { configs: installed ? ['cfg-1','installed-zcode','discovered-gateway'] : ['cfg-1'], added };
    }
    if (command === 'runtime_request' && args.action === 'chatRefresh' && args.payload.configId === 'discovered-gateway') {
      window.__calls.push({ action: args.action, payload: args.payload });
      const result = { models: gatewayHasModels ? [{ id: 'route-ready' }] : [], modes: [], fetchedAt: Date.now() };
      window.__savedCapabilities['discovered-gateway'] = result;
      return result;
    }
    const result = await invoke(command, args);
    if (command === 'runtime_request' && args.action === 'chatCatalog' && startingDirectory) {
      startingDirectory = false;
      await new Promise(resolve => { window.__releaseStartupCatalog = resolve; });
      return window.__firstInstall ? result : result.map(row => row.id === 'cfg-1' ? { ...row, ...old } : row);
    }
    if (command === 'runtime_request' && args.action === 'chatCatalog' && announced) {
      return [...result, { id: 'installed-zcode', name: 'ZCode', cliType: 'custom', agentType: 'zcode', supported: true,
        ...window.__savedCapabilities['installed-zcode'] }, { id: 'discovered-gateway', name: 'DeepSeek Harness', agentType: 'deepseek',
        supported: true, viaMagpie: true, ...window.__savedCapabilities['discovered-gateway'] }];
    }
    return result;
  };
})();`;

export const test = String.raw`
(() => {
  const results = [], errors = [];
  window.addEventListener('error', (event) => errors.push(event.message));
  window.addEventListener('unhandledrejection', (event) => errors.push(String(event.reason)));
  const assert = (condition, name) => { if (!condition) throw Error(name); results.push(name); };
  const waitFor = async (predicate, name) => {
    const deadline = Date.now() + 7000;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error(name);
  };
  const calls = (action) => window.__calls.filter(row => row.action === action);
  const readyModels = () => document.querySelector('#model-picker');
  window.addEventListener('load', async () => {
    try {
      assert(calls('start').length === 0, 'the first frame renders before automatic Agent startup');
      assert(readyModels().value === 'cached-old', 'first paint uses the last successful model catalog');
      await waitFor(() => window.__releaseStartupCatalog && window.__releaseStartupDiscovery && readyModels().value === 'provider/build-next',
        'the current Agent returns new models while discovery and the directory are still pending');
      assert(calls('start').length === 1 && calls('chatDiscoverAgents').length === 1, 'one automatic startup discovers a usable Agent with no click');
      assert(calls('chatRefresh').map(row => row.payload.configId).join() === 'cfg-1', 'background probing is limited to eligible configurations');
      assert(calls('chatRefresh')[0]?.payload.force === true && !readyModels().querySelector('[value="cached-old"]'),
        'startup rechecks a recently cached catalog and replaces its outdated models');
      window.__releaseStartupCatalog();
      window.__releaseStartupDiscovery();
      await new Promise(resolve => setTimeout(resolve, 30));
      assert(readyModels().value === 'provider/build-next' && !readyModels().querySelector('[value="cached-old"]'),
        'a late directory response cannot put the old model back');
      await waitFor(() => !document.querySelector('#refresh-models').disabled, 'initial background probe settles');
      window.__installAgent();
      window.__nextNativeCatalog = true;
      window.__advanceAgentDiscovery();
      await waitFor(() => readyModels().value === 'provider/build-next' &&
        document.querySelector('#agent-picker option[value="installed-zcode"]') &&
        calls('chatRefresh').some(row => row.payload.configId === 'installed-zcode'), 'the next background cycle discovers the newly installed Agent and changed model');
      assert(document.querySelector('#home-mode-picker option[value="ask-once"]') &&
        document.querySelector('#effort-select option[value="focused"]'), 'automatic refresh updates permissions and reasoning alongside the model');
      assert(calls('chatSend').length === 0 && calls('chatConnectAgent').length === 0, 'background preparation makes no send or manual-connect request');
      await waitFor(() => window.__savedCapabilities['installed-zcode'], 'the new Agent finishes its capability probe');
      await waitFor(() => window.__savedCapabilities['discovered-gateway'], 'the hidden gateway is probed in the background');
      assert(!document.querySelector('#agent-picker option[value="discovered-gateway"]'), 'an empty gateway stays hidden after a successful check');
      await new Promise(resolve => setTimeout(resolve, 20));
      readyModels().value = 'plain';
      readyModels().dispatchEvent(new Event('change', { bubbles: true }));
      window.__advanceAgentDiscovery();
      await waitFor(() => calls('chatDiscoverAgents').length === 3 && calls('chatRefresh').length >= 4, 'third foreground cycle runs');
      await new Promise(resolve => setTimeout(resolve, 20));
      assert(readyModels().value === 'plain' && calls('chatRefresh').filter(row => row.payload.configId === 'installed-zcode').length === 1,
        'automatic refresh preserves an explicit model and avoids rapid probes of unused Agents');
      window.__setDiscoveryHidden(true);
      window.__enableGatewayModels();
      window.__advanceAgentDiscovery(310000);
      await new Promise(resolve => setTimeout(resolve, 20));
      assert(calls('chatDiscoverAgents').length === 3, 'a hidden window does not probe');
      window.__setDiscoveryHidden(false);
      await waitFor(() => calls('chatDiscoverAgents').length === 4, 'showing the window catches up automatically');
      await waitFor(() => document.querySelector('#agent-picker option[value="discovered-gateway"]'),
        'the recovered gateway appears automatically without reopening settings');
      await window.AgentStudioRuntime.stop();
      window.__advanceAgentDiscovery();
      await new Promise(resolve => setTimeout(resolve, 30));
      assert(!window.AgentStudioRuntime.ready && calls('start').length === 1 && calls('chatDiscoverAgents').length === 4, 'explicit stop is respected');
      document.documentElement.dataset.uiTest = JSON.stringify({ ok: true, results, errors });
    } catch (error) {
      document.documentElement.dataset.uiTest = JSON.stringify({ ok: false, results, errors, error: String(error) });
    }
  });
})();`;

export const cold = {
  stub: stub + "\nwindow.__firstInstall = true; window.__savedCapabilities = {}; localStorage.removeItem('zettra-agent-snapshot-v1');",
  test: String.raw`
window.addEventListener('load', async () => {
  const results = [], errors = [];
  const check = (condition, name) => { if (!condition) throw Error(name); results.push(name); };
  const models = document.querySelector('#model-picker');
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 7000;
    while (!predicate()) {
      if (Date.now() >= deadline) throw Error('First-launch catalog timed out');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  window.addEventListener('unhandledrejection', event => errors.push(String(event.reason)));
  try {
    check(models.textContent.includes('正在读取模型') && !window.__calls.some(row => row.action === 'start'),
      'clean first paint describes background model loading');
    await waitFor(() => window.__releaseStartupCatalog && window.__releaseStartupDiscovery);
    check(!window.__calls.some(row => row.action === 'chatRefresh'), 'a clean launch waits for an installed configuration before probing');
    window.__releaseStartupCatalog();
    window.__releaseStartupDiscovery();
    await waitFor(() => models.value === 'provider/build-next');
    check(!window.__calls.some(row => ['chatConnectAgent', 'chatSend'].includes(row.action)),
      'a clean launch discovers both the Agent and its current models without interaction');
    document.documentElement.dataset.uiTest = JSON.stringify({ ok: true, results, errors });
  } catch (error) {
    document.documentElement.dataset.uiTest = JSON.stringify({ ok: false, results, errors, error: String(error) });
  }
});`,
};
