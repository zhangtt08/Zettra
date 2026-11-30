// Synthetic ACP with explicit fault modes; stays inside this run's private fixture.
import { createInterface } from 'node:readline';
import { appendFile, access } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const [capture] = process.argv.slice(2), root = path.dirname(capture);
if (!path.basename(root).startsWith('studio-fault-')) throw Error('Foreign fixture');
const sessions = new Set(), pending = new Map(), permissions = new Map();
const output = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const update = (sessionId, value) => output({ method: 'session/update', params: { sessionId, update: value } });

createInterface({ input: process.stdin })
  .on('close', () => process.exit(0))
  .on('line', (line) => {
    void (async () => {
      const { id, method, params, result } = JSON.parse(line);
      if (!method) {
        const permission = permissions.get(id);
        if (permission) {
          permissions.delete(id);
          permission(result);
          return;
        }
        pending.get(id)?.(result);
        pending.delete(id);
        return;
      }
      if (id === undefined) {
        if (method === 'session/cancel') {
          const turn = pending.get(params.sessionId);
          if (turn) {
            pending.delete(params.sessionId);
            output({ id: turn, result: { stopReason: 'cancelled' } });
          }
        }
        return;
      }
      if (method === 'initialize') {
        output({ id, result: { protocolVersion: params.protocolVersion, agentCapabilities: { loadSession: false }, agentInfo: { name: 'synthetic-fault', version: '1.0.0' }, authMethods: [] } });
      } else if (method === 'session/new') {
        if (!path.resolve(params.cwd).startsWith(root + path.sep)) throw Error('Foreign cwd');
        const sessionId = randomUUID();
        sessions.add(sessionId);
        output({ id, result: { sessionId, models: { currentModelId: 'native/synthetic', availableModels: [{ modelId: 'native/synthetic', name: 'Synthetic fault' }] } } });
      } else if (method === 'session/set_model') {
        output({ id, result: {} });
      } else if (method === 'session/prompt') {
        if (!sessions.has(params.sessionId)) throw Error('Foreign session');
        const prompt = params.prompt.filter((item) => item.type === 'text').map((item) => item.text).join('\n');
        await appendFile(capture, JSON.stringify({ sessionId: params.sessionId, prompt }) + '\n');
        const currentRequest = prompt.split('\n=== Current Request ===\n').at(-1);
        if (currentRequest.includes('FAULT_CRASH')) process.exit(37);
        if (currentRequest.includes('FAULT_AUTH')) {
          output({ id, error: { code: -32000, message: 'Unauthorized: invalid_token' } });
          return;
        }
        if (currentRequest.includes('FAULT_PERMISSION')) {
          const toolCall = { toolCallId: randomUUID(), title: 'Synthetic fault permission', kind: 'read', status: 'pending' };
          update(params.sessionId, { sessionUpdate: 'tool_call', ...toolCall });
          const requestId = 'permission-' + randomUUID();
          const decision = new Promise((resolve) => permissions.set(requestId, resolve));
          output({ id: requestId, method: 'session/request_permission', params: { sessionId: params.sessionId, toolCall, options: [{ optionId: 'allow_once', kind: 'allow_once', name: 'Allow' }, { optionId: 'reject_once', kind: 'reject_once', name: 'Reject' }] } });
          const answered = await decision;
          const optionId = answered?.outcome?.optionId;
          update(params.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: optionId === 'allow_once' ? 'completed' : 'failed' });
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PERMISSION_' + (optionId || 'none') } });
          output({ id, result: { stopReason: 'end_turn' } });
          return;
        }
        if (currentRequest.includes('FAULT_HANG')) {
          pending.set(params.sessionId, id);
          if (currentRequest.includes('FAULT_RELEASE')) {
            while (true) {
              try {
                await access(path.join(root, 'release'));
                break;
              } catch {
                await delay(50);
              }
            }
            if (pending.delete(params.sessionId)) output({ id, result: { stopReason: 'end_turn' } });
          }
          return;
        }
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FAULT_OK' } });
        output({ id, result: { stopReason: 'end_turn' } });
      } else {
        output({ id, error: { code: -32601, message: 'Unsupported synthetic method' } });
      }
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  });
