// Synthetic ACP peer: no model, account, shell tools or native history access.
import { createInterface } from 'node:readline';
import { appendFile, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { existsSync, watch } from 'node:fs';
const [role, capture, gate] = process.argv.slice(2);
if (!['analyst', 'reviewer', 'lead', 'forker'].includes(role) || !path.isAbsolute(capture) || !path.basename(path.dirname(capture)).startsWith('studio-collaboration-acp-')) throw new Error('Invalid synthetic fixture');
if (gate && (!path.isAbsolute(gate) || path.dirname(gate) !== path.dirname(capture))) throw new Error('Invalid synthetic gate');
const output = (value) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
const directories = new Map();
const cancellations = new Map();
const forks = path.join(path.dirname(capture), 'fork-calls.jsonl');
createInterface({ input: process.stdin }).on('line', (line) => {
  void (async () => {
    const message = JSON.parse(line);
    const { id, method, params } = message;
    if (method === 'session/cancel') {
      cancellations.get(params.sessionId)?.();
      if (id !== undefined) output({ id, result: {} });
      return;
    }
    if (id === undefined) return;
    if (method === 'initialize') output({ id, result: { protocolVersion: params.protocolVersion, agentCapabilities: { loadSession: false, ...(role === 'forker' ? { sessionCapabilities: { fork: {} } } : {}) }, agentInfo: { name: `synthetic-${role}`, version: '1.0.0' }, authMethods: [] } });
    else if (method === 'session/new') {
      const sessionId = randomUUID();
      directories.set(sessionId, params.cwd);
      if (role === 'forker') await appendFile(forks, `${JSON.stringify({ method, sessionId, cwd: params.cwd })}\n`);
      output({ id, result: { sessionId } });
    } else if (method === 'session/fork' && role === 'forker') {
      const history = (await readFile(forks, 'utf8')).trim().split('\n').map(JSON.parse);
      if (!history.some((row) => row.sessionId === params.sessionId)) throw new Error('Unexpected fork source');
      const sessionId = randomUUID();
      directories.set(sessionId, params.cwd);
      await appendFile(forks, `${JSON.stringify({ method, sessionId, sourceId: params.sessionId, cwd: params.cwd })}\n`);
      output({ id, result: { sessionId } });
    }
    else if (method === 'session/prompt') {
      const prompt = params.prompt.filter((item) => item.type === 'text').map((item) => item.text).join('\n');
      await appendFile(capture, `${JSON.stringify({ role, prompt, cwd: directories.get(params.sessionId) })}\n`);
      if (gate) {
        const released = await new Promise((resolve, reject) => {
          const finish = (value) => { watcher.close(); cancellations.delete(params.sessionId); resolve(value); };
          const watcher = watch(path.dirname(gate), (_event, name) => { if (name === path.basename(gate) && existsSync(gate)) finish(true); });
          cancellations.set(params.sessionId, () => finish(false));
          watcher.on('error', (error) => { watcher.close(); cancellations.delete(params.sessionId); reject(error); });
          if (existsSync(gate)) finish(true);
        });
        if (!released) { output({ id, result: { stopReason: 'cancelled' } }); return; }
        if ((await readFile(gate, 'utf8')) === 'fail') {
          output({ id, error: { code: -32603, message: 'Synthetic provider failure at the owned gate' } });
          return;
        }
      }
      if (role === 'lead') {
        // The lead peer answers the planning prompt with a strict plan naming
        // its two workers; any other prompt gets an ordinary text reply.
        const plan = gate && (await readFile(gate, 'utf8')) === 'bad-plan'
          ? '###PLAN###\n1. [agent=Unregistered worker] Invalid first plan.\n###END###'
          : prompt.includes('###PLAN###')
          ? '###PLAN###\n1. [agent=Synthetic analyst] Analyze the lead objective.\n2. [agent=Synthetic reviewer] Validate the analysis result.\n###END###'
          : 'SYNTHETIC_LEAD_TOKEN_5310: Acknowledged.';
        output({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: plan } } } });
        output({ id, result: { stopReason: 'end_turn' } });
        return;
      }
      const result = role === 'analyst' ? 'SYNTHETIC_ANALYSIS_TOKEN_4927: Plan and constraints complete.' : 'SYNTHETIC_REVIEW_TOKEN_8193: Analysis received and validated.';
      output({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: result } } } });
      output({ id, result: { stopReason: 'end_turn' } });
    } else output({ id, error: { code: -32601, message: `Synthetic unsupported method: ${method}` } });
  })().catch((error) => { console.error(error.message); process.exitCode = 1; });
});
