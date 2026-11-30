// Synthetic ACP that performs one gateway call inside a turn; private fixture only.
import { createInterface } from 'node:readline';
import { appendFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const [capture] = process.argv.slice(2), root = path.dirname(capture);
if (!path.basename(root).startsWith('studio-gateway-')) throw Error('Foreign fixture');
const gatewayUrl = process.env.GATEWAY_URL;
if (!gatewayUrl) throw Error('GATEWAY_URL is required');
const sessions = new Set();
const output = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const update = (sessionId, value) => output({ method: 'session/update', params: { sessionId, update: value } });

createInterface({ input: process.stdin })
  .on('close', () => process.exit(0))
  .on('line', (line) => {
    void (async () => {
      const { id, method, params } = JSON.parse(line);
      if (!method) return;
      if (method === 'initialize') {
        output({ id, result: { protocolVersion: params.protocolVersion, agentCapabilities: { loadSession: false }, agentInfo: { name: 'synthetic-gateway', version: '1.0.0' }, authMethods: [] } });
      } else if (method === 'session/new') {
        if (!path.resolve(params.cwd).startsWith(root + path.sep)) throw Error('Foreign cwd');
        const sessionId = randomUUID();
        sessions.add(sessionId);
        output({ id, result: { sessionId, models: { currentModelId: 'native/synthetic', availableModels: [{ modelId: 'native/synthetic', name: 'Synthetic gateway' }] } } });
      } else if (method === 'session/set_model') {
        output({ id, result: {} });
      } else if (method === 'session/prompt') {
        if (!sessions.has(params.sessionId)) throw Error('Foreign session');
        const prompt = params.prompt.filter((item) => item.type === 'text').map((item) => item.text).join('\n');
        await appendFile(capture, JSON.stringify({ sessionId: params.sessionId, prompt }) + '\n');
        try {
          const response = await fetch(gatewayUrl, { signal: AbortSignal.timeout(15000) });
          const text = await response.text();
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'GATEWAY_OK ' + response.status + ' ' + text.slice(0, 40) } });
          output({ id, result: { stopReason: 'end_turn' } });
        } catch (error) {
          output({ id, error: { code: -32000, message: 'gateway unavailable: ' + error.message } });
        }
      } else {
        output({ id, error: { code: -32601, message: 'Unsupported synthetic method' } });
      }
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  });
