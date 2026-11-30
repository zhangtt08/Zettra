// Synthetic ACP peers only write in this run's private worktrees.
import { createInterface } from 'node:readline';
import { appendFile, writeFile, readFile } from 'node:fs/promises';
import { existsSync, watch } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
const [role, capture, gate] = process.argv.slice(2), fixture = path.dirname(capture);
if (!['one', 'two', 'reviewer', 'planner'].includes(role) || !path.basename(fixture).startsWith('studio-parallel-acp-') || path.dirname(gate) !== fixture) throw Error('Invalid synthetic ACP fixture');
const output = (value) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`), sessions = new Map();
createInterface({ input: process.stdin }).on('line', (line) => { void (async () => {
  const { id, method, params } = JSON.parse(line); if (id === undefined) return;
  if (method === 'initialize') output({ id, result: { protocolVersion: params.protocolVersion, agentCapabilities: { loadSession: false }, agentInfo: { name: `synthetic-${role}`, version: '1.0.0' }, authMethods: [] } });
  else if (method === 'session/new') { const sessionId = randomUUID(); sessions.set(sessionId, params.cwd); output({ id, result: { sessionId, models: { currentModelId: 'synthetic-local', availableModels: [{ modelId: 'synthetic-local', name: 'Synthetic local' }] } } }); }
  else if (method === 'session/set_model') output({ id, result: {} });
  else if (method === 'session/prompt') {
    const cwd = sessions.get(params.sessionId), prompt = params.prompt.filter((item) => item.type === 'text').map((item) => item.text).join('\n');
    if (role === 'planner') {
      if (path.resolve(cwd) !== path.join(fixture, 'project')) throw Error('Planner cwd is not this fixture project');
      await appendFile(capture, `${JSON.stringify({ role, cwd, prompt })}\n`);
      const text = [
        '###PLAN###', '1. [agent=Synthetic one] Prepare the first artifact.',
        '2. [agent=Synthetic two] Prepare the independent second artifact.',
        ...(prompt.includes('SYNTHETIC_MISSING_REVIEWER') ? [] : ['[reviewer=Synthetic reviewer]']),
        '###END###',
      ].join('\n');
      output({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
      output({ id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (!cwd.includes('desktop-worktrees')) throw Error('Peer cwd is not an isolated worktree');
    await appendFile(capture, `${JSON.stringify({ role, cwd, prompt })}\n`);
    if (role !== 'reviewer' && !existsSync(gate)) await new Promise((resolve) => { const watcher = watch(fixture, () => { if (existsSync(gate)) { watcher.close(); resolve(); } }); if (existsSync(gate)) { watcher.close(); resolve(); } });
    if (role === 'two' && !prompt.includes('SYNTHETIC_AUTO_PARALLEL_GOAL')) {
      const previous = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).filter((row) => row.role === 'two');
      if (previous.length === 1) {
        const failGate = path.join(fixture, 'fail-two');
        if (!existsSync(failGate)) await new Promise((resolve) => { const watcher = watch(fixture, () => { if (existsSync(failGate)) { watcher.close(); resolve(); } }); if (existsSync(failGate)) { watcher.close(); resolve(); } });
        output({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FAILED_TWO_VISIBLE' } } } });
        output({ id, error: { code: -32603, message: 'Synthetic intentional branch failure' } }); return;
      }
      if (!prompt.includes('FAILED_TWO_VISIBLE') || !prompt.includes('RESULT_one')) throw Error('Retry shared context missing');
    }
    if (role === 'reviewer') {
      if (!prompt.includes('RESULT_one') || !prompt.includes('RESULT_two')) throw Error('Shared branch context missing');
      if (!(await readFile(path.join(cwd, 'one.txt'), 'utf8')).includes('one') || !(await readFile(path.join(cwd, 'two.txt'), 'utf8')).includes('two')) throw Error('Merged branch artifacts missing');
      await writeFile(path.join(cwd, 'verified.txt'), 'both branches verified');
      if (prompt.includes('SYNTHETIC_AUTO_FIX')) await writeFile(path.join(cwd, 'auto-fixed.txt'), 'bounded automatic repair');
      if (prompt.includes('SYNTHETIC_REVISION_REQUEST')) {
        if (!prompt.includes('RESULT_reviewer')) throw Error('Previous reviewer context missing');
        await writeFile(path.join(cwd, 'revised.txt'), 'follow-up review verified');
      }
    } else await writeFile(path.join(cwd, `${role}.txt`), `branch ${role}`);
    const reviews = role === 'reviewer' ? (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).filter((row) => row.role === 'reviewer').length : 0;
    const verdict = role === 'reviewer' && prompt.includes('AGENT_STUDIO_REVIEW=') ? `\nAGENT_STUDIO_REVIEW=${JSON.stringify(reviews === 1 ? { status: 'needs_changes', issues: 'SYNTHETIC_AUTO_FIX: add auto-fixed.txt' } : { status: 'ready', issues: '' })}` : '';
    output({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `RESULT_${role}: files and validation complete.${verdict}` } } } });
    output({ id, result: { stopReason: 'end_turn' } });
  } else if (method === 'session/cancel') output({ id, result: {} });
  else output({ id, error: { code: -32601, message: 'Synthetic unsupported method' } });
})().catch((error) => { console.error(error); process.exit(1); }); });
