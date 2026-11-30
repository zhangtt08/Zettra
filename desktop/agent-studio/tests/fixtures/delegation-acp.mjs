// Synthetic Agent: uses only the MCP server supplied to its own ACP session.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { readFile, appendFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const [role, fixture, cliPackage] = process.argv.slice(2);
assert.ok(['root', 'left', 'right'].includes(role));
assert.ok(path.basename(fixture).startsWith('studio-delegation-acp-'));
const require = createRequire(cliPackage);
const { Client } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')));
const { StreamableHTTPClientTransport } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js')));
const { StdioClientTransport } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/stdio.js')));
const sessions = new Map();
const output = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const record = value => appendFile(path.join(fixture, 'events.jsonl'), JSON.stringify({ role, ...value }) + '\n');
const say = (sessionId, text) => output({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
async function call(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) {
    const text = result.content?.filter(row => row.type === 'text').map(row => row.text).join('\n') || '';
    await record({ phase: 'tool-error', name, error: text.slice(0, 2000) });
    throw Error('Synthetic MCP request rejected: ' + name);
  }
  const text = result.content?.find(row => row.type === 'text')?.text;
  return text ? JSON.parse(text) : result.structuredContent;
}
createInterface({ input: process.stdin }).on('line', line => { void (async () => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    output({ id, result: { protocolVersion: params.protocolVersion, agentCapabilities: { loadSession: false, mcpCapabilities: { http: true } }, agentInfo: { name: 'synthetic-delegation-' + role, version: '1.0.0' }, authMethods: [] } });
  } else if (method === 'session/new') {
    const sessionId = randomUUID();
    sessions.set(sessionId, { servers: params.mcpServers, count: 0, left: false, right: false });
    output({ id, result: { sessionId } });
  } else if (method === 'session/prompt') {
    const session = sessions.get(params.sessionId);
    assert.ok(session);
    session.count++;
    const text = params.prompt.filter(row => row.type === 'text').map(row => row.text).join('\n');
    if (process.env.LODY_TITLE_AGENT === '1') {
      await record({ phase: 'title-input' });
      say(params.sessionId, 'Synthetic delegation ' + role);
      output({ id, result: { stopReason: 'end_turn' } });
      return;
    }
    const marker = text.match(/STUDIO_DELEGATION_[0-9a-f-]{36}/)?.[0];
    assert.ok(marker, 'Only this fixture marker may drive synthetic work');
    if (text.includes('CONTINUE_AFTER_DELEGATION')) {
      // The continuation context ships as a JSON-encoded <shared_sources> excerpt since
      // the sourced-context change; accept both the raw and the escaped value form.
      assert.ok(text.includes('COLLAB_RESULT') && /value\\?\"\s*:\s*14/.test(text), 'Handoff must retain the earlier completed collaboration result');
      await record({ phase: 'handoff-continuation', marker });
      say(params.sessionId, 'CONTINUED_DELEGATION marker=' + marker + ' total=14');
    } else if (role !== 'root') {
      await record({ phase: 'child-input', marker });
      say(params.sessionId, 'CHILD_RESULT role=' + role + ' value=' + (role === 'left' ? 6 : 8) + ' marker=' + marker);
    } else if (session.count === 1) {
      const server = session.servers?.find(row => row.name === 'agentstudio');
      assert.ok(server, 'The normal owner must supply its builtin MCP server');
      let transport;
      if (server.type === 'http') {
        const url = new URL(server.url);
        assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
        transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: Object.fromEntries((server.headers || []).map(row => [row.name, row.value])) } });
      } else {
        assert.equal(server.command, process.execPath);
        assert.equal(path.resolve(server.args[0]), path.join(path.dirname(process.execPath), 'cli/index.js'));
        transport = new StdioClientTransport({ command: server.command, args: server.args, env: { ...process.env, ...Object.fromEntries((server.env || []).map(row => [row.name, row.value])) }, stderr: 'pipe' });
      }
      await record({ phase: 'mcp-transport', transport: server.type === 'http' ? 'http' : 'stdio' });
      const mcp = new Client({ name: 'studio-synthetic-delegation', version: '1.0.0' });
      try {
        await mcp.connect(transport);
        const options = await call(mcp, 'session_create_options', {});
        const seed = JSON.parse(await readFile(path.join(fixture, 'inputs.json'), 'utf8'));
        assert.equal(typeof options.defaultMachineId, 'string');
        const args = { operationId: seed.operationId, deadlineSeconds: 180, defaults: { machineId: options.defaultMachineId, useCurrentSessionAsParent: true }, items: seed.agents.map(agent => ({ agentConfigId: agent.id, prompt: 'Return your synthetic CHILD_RESULT with marker ' + marker })) };
        await call(mcp, 'session_create_many', args);
        await call(mcp, 'session_create_many', args);
        await record({ phase: 'accepted', operationId: seed.operationId, marker });
        say(params.sessionId, 'DELEGATION_ACCEPTED ' + seed.operationId);
      } finally { await mcp.close(); }
    } else {
      assert.ok(text.includes('CHILD_RESULT'), 'Follow-up must contain child results delivered by the owner');
      session.left ||= text.includes('role=left value=6');
      session.right ||= text.includes('role=right value=8');
      const hasLeft = session.left, hasRight = session.right;
      await record({ phase: 'result-batch', marker, hasLeft, hasRight });
      say(params.sessionId, 'COLLAB_RESULT ' + JSON.stringify({ marker, hasLeft, hasRight, value: hasLeft && hasRight ? 14 : null }));
    }
    output({ id, result: { stopReason: 'end_turn' } });
  } else if (method === 'session/cancel') output({ id, result: {} });
  else output({ id, error: { code: -32601, message: 'Synthetic unsupported method' } });
})().catch(async error => {
  await record({ phase: 'fixture-error', kind: error.name, message: error.message });
  output({ id: JSON.parse(line).id, error: { code: -32603, message: 'Synthetic fixture failed; inspect its private event receipt' } });
}); });
