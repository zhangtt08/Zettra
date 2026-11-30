import { mkdtempSync, rmSync } from 'node:fs';
import { writeFile, readFile, readdir, mkdir, link, symlink, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionId } from '@lody/shared';
import {
  createFileSessionForkOperationStore,
  inspectRestoredForkMarkers,
  quarantineRestoredForkMarkers,
  type SessionForkOperationMarker,
} from './session-fork-operation-store';

const marker: SessionForkOperationMarker = {
  version: 1,
  workspaceId: 'workspace-1',
  machineId: 'machine-1',
  targetSessionId: 'target-session',
  operationId: 'session-fork:target-session',
  createdAt: '2026-08-16T00:00:00.000Z',
  title: '(fork) Original',
  cleanup: {
    project: { kind: 'local', localProjectId: 'local-project-1' as never },
    branch: 'main',
    workdir: '/source/project-root',
    requesterUserId: 'user-1',
    agentConfigId: 'agent-config-1',
    cliType: 'builtin',
    agentType: 'codex',
  },
};

describe('file session fork operation store', () => {
  let tempHome: string;

  beforeEach(() => {
    tempHome = mkdtempSync(path.join(os.tmpdir(), 'lody-fork-operation-store-'));
    vi.stubEnv('HOME', tempHome);
    // Pin the data root the store derives, so the literal `.lody` the assertions
    // below join stays correct: without `LODY_PLATFORM`, `getLodyDataDir()` picks
    // the OSS profile's `.lody-oss` instead (as CI does).
    vi.stubEnv('LODY_DATA_DIR', path.join(tempHome, '.lody'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tempHome, { recursive: true, force: true });
  });

  it('records and lists markers', async () => {
    const store = createFileSessionForkOperationStore();
    await store.record(marker);
    expect(await store.list()).toEqual([marker]);
  });

  it('overwrites the marker for the same target session', async () => {
    const store = createFileSessionForkOperationStore();
    const retried = { ...marker, operationId: 'session-fork:target-session-retry' };
    await store.record(marker);
    await store.record(retried);
    expect(await store.list()).toEqual([retried]);
  });

  it('skips corrupt entries instead of failing the listing', async () => {
    const store = createFileSessionForkOperationStore();
    await store.record(marker);
    const root = path.join(tempHome, '.lody', 'session-fork-operations');
    await writeFile(path.join(root, 'corrupt.json'), 'not json', 'utf8');
    await writeFile(path.join(root, 'wrong-shape.json'), JSON.stringify({ version: 2 }), 'utf8');
    expect(await store.list()).toEqual([marker]);
  });

  it('clears markers and tolerates missing files', async () => {
    const store = createFileSessionForkOperationStore();
    await store.record(marker);
    await store.clear('target-session' as SessionId);
    expect(await store.list()).toEqual([]);
    await store.clear('target-session' as SessionId);
  });

  it('reads a single marker back and returns null for unknown targets', async () => {
    const store = createFileSessionForkOperationStore();
    await store.record(marker);
    expect(await store.read('target-session' as SessionId)).toEqual(marker);
    expect(await store.read('unknown-session' as SessionId)).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('creates the store root with owner-only POSIX permissions', async () => {
    const store = createFileSessionForkOperationStore();
    await store.record(marker);
    const root = path.join(tempHome, '.lody', 'session-fork-operations');
    const { stat } = await import('node:fs/promises');
    expect((await stat(root)).mode & 0o777).toBe(0o700);
  });

  it('lists nothing when the store directory does not exist', async () => {
    expect(await createFileSessionForkOperationStore().list()).toEqual([]);
  });

  const scope = { workspaceIds: ['workspace-1'], machineId: 'machine-1', userId: 'user-1' };
  const restoredMarker = (): SessionForkOperationMarker => ({ ...marker, targetSessionId: '11111111-1111-4111-8111-111111111111', operationId: 'session-fork:11111111-1111-4111-8111-111111111111' });
  const markerName = (target: string) => createHash('sha256').update(target).digest('hex') + '.json';
  const markerRoot = () => path.join(tempHome, '.lody', 'session-fork-operations');

  it('strictly inspects an accepted marker and preserves interrupted temporary bytes without changing either', async () => {
    const value = restoredMarker(), store = createFileSessionForkOperationStore(); await store.record(value);
    const temporary = markerName(value.targetSessionId) + '.123.22222222-2222-4222-8222-222222222222.tmp', partial = Buffer.from([0xff, 0x00, 0x7b]);
    await writeFile(path.join(markerRoot(), temporary), partial);
    const snapshot = await inspectRestoredForkMarkers(scope), accepted = snapshot.files.find(file => file.marker);
    expect(snapshot.exists).toBe(true); expect(snapshot.files).toHaveLength(2); expect(accepted?.marker).toEqual(value);
    expect(Buffer.from(snapshot.files.find(file => file.name === temporary)?.base64 ?? '', 'base64')).toEqual(partial);
    expect(Buffer.from(accepted?.base64 ?? '', 'base64')).toEqual(await readFile(path.join(markerRoot(), markerName(value.targetSessionId))));
    expect(await store.list()).toEqual([value]); expect(await readFile(path.join(markerRoot(), temporary))).toEqual(partial);
  });

  it.each(['workspace', 'machine', 'requester', 'target-name'] as const)('rejects a restored %s mismatch without retiring the source marker', async kind => {
    const value = restoredMarker();
    if (kind === 'workspace') value.workspaceId = 'another-workspace';
    if (kind === 'machine') value.machineId = 'another-machine';
    if (kind === 'requester') value.cleanup = { ...value.cleanup, requesterUserId: 'another-user' };
    const name = markerName(kind === 'target-name' ? 'another-target' : value.targetSessionId);
    await mkdir(markerRoot(), { recursive: true }); const raw = Buffer.from(JSON.stringify(value)); await writeFile(path.join(markerRoot(), name), raw);
    await expect(inspectRestoredForkMarkers(scope)).rejects.toThrow('ownership');
    expect(await readFile(path.join(markerRoot(), name))).toEqual(raw); expect(await readdir(markerRoot())).toEqual([name]);
  });

  it.each(['corrupt', 'unsupported-version', 'unknown-name', 'directory', 'hardlink', 'symlink', 'oversized'] as const)('does not silently skip a restored %s entry', async kind => {
    const value = restoredMarker(), name = kind === 'unknown-name' ? 'unknown.json' : markerName(value.targetSessionId);
    await mkdir(markerRoot(), { recursive: true }); const file = path.join(markerRoot(), name), outside = path.join(tempHome, 'owned-outside-sentinel');
    await writeFile(outside, 'OWNED_SYNTHETIC_SENTINEL');
    if (kind === 'directory') await mkdir(file);
    else if (kind === 'hardlink') await link(outside, file);
    else if (kind === 'symlink') await symlink(outside, file, 'file');
    else await writeFile(file, kind === 'oversized' ? Buffer.alloc(1024 * 1024 + 1) : kind === 'corrupt' ? 'invalid-json' : JSON.stringify({ ...value, ...(kind === 'unsupported-version' ? { version: 2 } : {}) }));
    await expect(inspectRestoredForkMarkers(scope)).rejects.toThrow();
    expect(await readFile(outside, 'utf8')).toBe('OWNED_SYNTHETIC_SENTINEL'); expect(await readdir(markerRoot())).toEqual([name]); expect(await lstat(file)).toBeDefined();
  });

  it('does not create an absent restored marker index', async () => {
    expect(await inspectRestoredForkMarkers(scope)).toEqual({ root: markerRoot(), exists: false, files: [] });
    await expect(lstat(markerRoot())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  const recoveryDestination = () => path.join(tempHome, '.lody', 'desktop-restore-records', '33333333-3333-4333-8333-333333333333', 'fork-markers');
  it('quarantines exact accepted and temporary files outside live discovery without invoking recovery', async () => {
    const value = restoredMarker(), store = createFileSessionForkOperationStore(); await store.record(value);
    const temporary = markerName(value.targetSessionId) + '.123.22222222-2222-4222-8222-222222222222.tmp'; await writeFile(path.join(markerRoot(), temporary), Buffer.from([0xff, 0x00]));
    const snapshot = await inspectRestoredForkMarkers(scope), destination = recoveryDestination(); await mkdir(path.dirname(destination), { recursive: true });
    const result = await quarantineRestoredForkMarkers(snapshot, destination, scope);
    expect(result).toEqual({ markers: 1, files: 2, directory: path.join(destination, 'queue') });
    expect(await store.list()).toEqual([]); expect((await inspectRestoredForkMarkers(scope)).exists).toBe(false);
    for (const file of snapshot.files) expect(await readFile(path.join(destination, 'queue', file.name))).toEqual(Buffer.from(file.base64, 'base64'));
  });

  it('refuses changed markers instead of moving newer work', async () => {
    const value = restoredMarker(), store = createFileSessionForkOperationStore(); await store.record(value);
    const snapshot = await inspectRestoredForkMarkers(scope); await store.record({ ...value, title: 'Newer accepted state' });
    await expect(quarantineRestoredForkMarkers(snapshot, recoveryDestination(), scope)).rejects.toThrow('changed during restore');
    expect(await store.list()).toEqual([{ ...value, title: 'Newer accepted state' }]);
  });

  it('preserves an existing recovery directory and leaves live markers untouched', async () => {
    const value = restoredMarker(), store = createFileSessionForkOperationStore(); await store.record(value);
    const snapshot = await inspectRestoredForkMarkers(scope), destination = recoveryDestination(); await mkdir(destination, { recursive: true }); await writeFile(path.join(destination, 'sentinel'), 'EXISTING_RECOVERY_KEEP');
    await expect(quarantineRestoredForkMarkers(snapshot, destination, scope)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(path.join(destination, 'sentinel'), 'utf8')).toBe('EXISTING_RECOVERY_KEEP'); expect(await store.list()).toEqual([value]);
  });

  it('rejects a linked recovery parent and a destination outside the private records', async () => {
    const value = restoredMarker(), store = createFileSessionForkOperationStore(); await store.record(value);
    const snapshot = await inspectRestoredForkMarkers(scope), destination = recoveryDestination(), outside = path.join(tempHome, 'owned-recovery-link-target');
    await mkdir(outside); await mkdir(path.dirname(path.dirname(destination)), { recursive: true }); await symlink(outside, path.dirname(destination), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(quarantineRestoredForkMarkers(snapshot, destination, scope)).rejects.toThrow('not independent');
    await expect(quarantineRestoredForkMarkers(snapshot, path.join(tempHome, 'unowned-destination'), scope)).rejects.toThrow('private restore record');
    expect(await readdir(outside)).toEqual([]); expect(await store.list()).toEqual([value]);
  });

  it('leaves an absent index absent during quarantine', async () => {
    const snapshot = await inspectRestoredForkMarkers(scope);
    expect(await quarantineRestoredForkMarkers(snapshot, recoveryDestination(), scope)).toEqual({ markers: 0, files: 0 });
    await expect(lstat(path.dirname(recoveryDestination()))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
