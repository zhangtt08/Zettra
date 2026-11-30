import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeChildProcess, FakeProcessTable } from '@lody/shared/node/process-testing';
import type { ProcessExit, ProcessHandleLegacy } from '@lody/shared/node/process';
import type { Logger } from '@/utils/logger';
const controls = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('@lody/shared/node/process', () => ({ startProcessLegacy: controls.spawn }));
vi.mock('@/platform/process-options', () => ({ toShared: () => ({}) }));
import { startLodyMcpHttpServer, stopLodyMcpHttpServer, getLodyMcpHttpEndpoint } from './lody-mcp-http-server';

const logger: Logger = { info:()=>{},warn:()=>{},error:()=>{},success:()=>{},debug:()=>{},trace:()=>{},setLevel:()=>{},setDebug:()=>{},child:()=>logger,close:async()=>{} };
const children: Array<ReturnType<typeof peer>> = [];
function peer(graceful = true) {
  const child = new FakeChildProcess(1001 + children.length, new FakeProcessTable()), handshake = new PassThrough();
  Object.assign(child, { stdio: [child.stdin, child.stdout, child.stderr, handshake] });
  const { promise: exited, resolve: settle } = Promise.withResolvers<ProcessExit>();
  const finish = (code: number | null = 0, signal: NodeJS.Signals | null = null) => { if (child.exitCode !== null || child.signalCode !== null) return; child.exitCode = code; child.signalCode = signal; settle({code,signal}); child.emit('exit',code,signal); child.emit('close',code,signal); };
  child.stdin.resume(); if (graceful) child.stdin.on('end', () => finish());
  const handle: ProcessHandleLegacy = {child:child.asChildProcess(),exited,terminate:async()=>{ if (!graceful) finish(null,'SIGKILL'); }};
  return { child,handshake,handle,finish };
}
afterEach(async () => { for (const row of children) row.finish(); await vi.advanceTimersByTimeAsync(0); await stopLodyMcpHttpServer(); children.length = 0; controls.spawn.mockReset(); vi.useRealTimers(); });

describe('owned MCP host shutdown', () => {
  it('closes the private input and joins exit before returning, including an exit already observed after handshake', async () => {
    vi.useFakeTimers(); const row = peer(); children.push(row); controls.spawn.mockReturnValue(row.handle);
    await startLodyMcpHttpServer({logger}); row.handshake.write('{"type":"lody-mcp-http-listening","port":12345}\n');
    let stopped = false; const receipt = stopLodyMcpHttpServer().then(() => { stopped = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(row.child.stdin.writableEnded).toBe(true); expect(row.child.exitCode).toBe(0); expect(stopped).toBe(true); expect(getLodyMcpHttpEndpoint()).toBeNull(); await receipt;
  });
  it('can stop before the handshake without publishing a retired endpoint', async () => {
    vi.useFakeTimers(); const row = peer(); children.push(row); controls.spawn.mockReturnValue(row.handle);
    await startLodyMcpHttpServer({logger}); const receipt = stopLodyMcpHttpServer(); await vi.advanceTimersByTimeAsync(0);
    expect(row.child.exitCode).toBe(0); expect(getLodyMcpHttpEndpoint()).toBeNull(); await receipt;
  });
  it('retains the existing owned termination fallback when the input protocol is ignored', async () => {
    vi.useFakeTimers(); const row = peer(false); children.push(row); controls.spawn.mockReturnValue(row.handle);
    await startLodyMcpHttpServer({logger}); row.handshake.write('{"type":"lody-mcp-http-listening","port":12345}\n'); await vi.advanceTimersByTimeAsync(0);
    expect(getLodyMcpHttpEndpoint()?.url).toBe('http://127.0.0.1:12345/mcp');
    const receipt = stopLodyMcpHttpServer(); await vi.advanceTimersByTimeAsync(5000);
    expect(row.child.stdin.writableEnded).toBe(true); expect(row.child.signalCode).toBe('SIGKILL'); expect(getLodyMcpHttpEndpoint()).toBeNull(); await receipt;
  });
});
