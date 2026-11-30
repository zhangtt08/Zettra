import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoroRepo } from 'loro-repo';
import { SqliteRepoStore } from 'loro-repo/storage/sqlite';
import {
  getMachineFlockDocId, getMachineRoomId, machineFlockKeys, writeMachineFlockRowToFlock,
  readMachineFlockRowsFromFlock, getMachineFlockAgentConfigs, getMachineFlockProviderSetups,
  type AgentConfigId, type MachineId, type WorkspaceId, type SessionId, type LocalProjectId,
} from '@lody/shared';
import { ProviderSetupManager } from '../provider-setup-manager';
import * as codexProfiles from '../../agent/codex-profile-store';
import type { Logger } from '@/utils/logger';
import { readRestoredMachineCommands, retireRestoredMachineCommands, verifyRestoredMachineCommands, type RestoredMachineCommandsSnapshot } from './restored-machine-commands';
import { relocateRestoredProjectPaths, restoredProjectCatalog, verifyRestoredProjectPaths, type RestoredProjectPathsSnapshot } from './restored-project-paths';

const owner = { workspaceId: 'workspace' as WorkspaceId, machineId: 'machine' as MachineId, userId: 'owner' };
const roots: string[] = [], repos = new Set<LoroRepo>();
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const repo of repos) await repo.destroy(); repos.clear();
  for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true });
});
async function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'studio-restored-commands-')); roots.push(directory);
  const openRepo = async () => {
    const store = new SqliteRepoStore({ path: path.join(directory, 'repo.sqlite3') });
    try { const repo = await LoroRepo.create({ storageAdapter: store.storage, metaDebounceCommitMs: 0 }); repos.add(repo); return repo; }
    catch (error) { store.close(); throw error; }
  };
  let repo = await openRepo();
  const config = { id: 'published' as AgentConfigId, machineId: owner.machineId, name: 'Synthetic published', cliType: 'builtin' as const, agentType: 'codex' as const, env: {}, prompt: '' };
  await repo.upsertDocMeta(getMachineRoomId(owner.machineId), { id: owner.machineId, ownerUserId: owner.userId, name: 'Synthetic machine', opaque: { keep: true }, needToArchiveSessions: { 'legacy-archive': true }, needToDeleteSessions: { 'legacy-delete': { originalRootPath: directory, branchName: 'kept' } } });
  const handle = await repo.openFlockDoc(getMachineFlockDocId(owner.workspaceId, owner.machineId));
  const flock = handle.flock;
  writeMachineFlockRowToFlock(flock, { key: machineFlockKeys.agentConfig(config.id), value: config }, 1);
  flock.set(['opaque-future'], { nested: ['unchanged', { keep: true }] }, 1); flock.commit();
  for (const key of [machineFlockKeys.archiveSessionCommand('archive' as SessionId), machineFlockKeys.deleteSessionCommand('delete' as SessionId), machineFlockKeys.deleteLocalProjectCommand('project' as LocalProjectId)]) {
    flock.set(key, { v: 1, requestedAt: 1, requestedBy: owner.userId, originalRootPath: directory, cleanupWorktrees: true, futureReceipt: 'preserved' }, 1);
  }
  flock.set(machineFlockKeys.deleteLocalProjectCommand('completed' as LocalProjectId), { v: 1, requestedAt: 1, status: 'completed', originalRootPath: directory, opaqueReport: 'preserved' }, 1);
  for (const status of ['queued', 'preparing-runtime', 'verifying', 'awaiting-auth', 'failed'] as const) {
    const id = `setup-${status}` as AgentConfigId;
    writeMachineFlockRowToFlock(flock, { key: machineFlockKeys.providerSetup(id), value: { v: 1, id, machineId: owner.machineId, config: { ...config, id }, status, attempt: 2, createdAt: 1, updatedAt: 1 } }, 1);
  }
  // A copied cancellation can delete a published config too; never execute it on restore.
  writeMachineFlockRowToFlock(flock, { key: machineFlockKeys.providerSetupCancellation(config.id), value: { v: 1, id: config.id, machineId: owner.machineId, cancelledAt: 1 } }, 1);
  writeMachineFlockRowToFlock(flock, { key: machineFlockKeys.sessionLaunchConfig('session' as SessionId), value: { env: { SYNTHETIC_CONTROL: 'preserved' }, customAcp: { command: 'NEVER_EXECUTE', args: [] } } }, 1);
  flock.commit(); await repo.flush();
  return { get repo() { return repo; }, config, flock, directory,
    options: (preserve: (snapshot: RestoredMachineCommandsSnapshot) => Promise<void>) => ({ ...owner, manager: { repo }, restoredAt: 10, preserve }),
    async reopen() { await repo.destroy(); repos.delete(repo); repo = await openRepo(); },
  };
}

describe('Copied-profile project path relocation', () => {
  async function projects() {
    const f = await fixture();
    vi.stubEnv('LODY_DATA_DIR', f.directory);
    const sourceRoots = [path.join(f.directory, 'missing-source-long'), path.join(f.directory, 'SOURCE~1')] as const;
    const task = randomUUID(), worker = `desktop-worktrees/${task}/worker-1`, review = `desktop-worktrees/${task}/review`;
    const row = (id: string, rootPath: string) => ({ id, name: 'Synthetic preserved project', rootPath, createdAtMs: 1, history: { preserved: 'opaque historical catalog' }, future: { keep: true } });
    f.flock.set(['localProject', 'worker'], row('worker', path.join(sourceRoots[0], worker)), 999999);
    f.flock.set(['localProject', 'original'], row('original', path.join(f.directory, 'unrelated-project')), 1);
    f.flock.commit();
    await f.repo.upsertDocMeta(getMachineRoomId(owner.machineId), { localProjects: { worker: row('worker', path.join(sourceRoots[1], worker)), reviewer: row('reviewer', path.join(sourceRoots[0], review)) } });
    await f.repo.flush();
    const relocations = [{ workspaceId: owner.workspaceId, projectId: 'worker', relativePath: worker }, { workspaceId: owner.workspaceId, projectId: 'reviewer', relativePath: review }];
    return { ...f, get repo() { return f.repo; }, worker, review, sourceRoots, relocations,
      options: (preserve: (snapshot: RestoredProjectPathsSnapshot) => Promise<void>): Parameters<typeof relocateRestoredProjectPaths>[0] => ({ ...owner, manager: f, restoredAt: 10, sourceRoots, registeredWorktrees: [worker, review], relocations, preserve }),
    };
  }

  it('relocates Flock and legacy paths after preservation, retains unknown fields and unrelated projects, and verifies disk reopen without reading missing source directories', async () => {
    const f = await projects(), before = await readRestoredMachineCommands(f, owner);
    let saved: RestoredProjectPathsSnapshot | undefined;
    expect(await relocateRestoredProjectPaths(f.options(async snapshot => { saved = snapshot; }))).toEqual({ projects: 2 });
    expect(saved).toMatchObject({ ...before, sourceRoots: f.sourceRoots, relocations: f.relocations, targetDataRoot: f.directory });
    await f.reopen();
    if (!saved) throw new Error('Missing project recovery record');
    const after = await readRestoredMachineCommands(f, owner);
    expect(after.rows.find(row => row.key[0] === 'localProject' && row.key[1] === 'worker')?.value).toMatchObject({ rootPath: path.join(f.directory, f.worker), future: { keep: true } });
    expect(after.metadata?.localProjects).toMatchObject({ worker: { rootPath: path.join(f.directory, f.worker), future: { keep: true } }, reviewer: { rootPath: path.join(f.directory, f.review) } });
    await verifyRestoredProjectPaths(f, saved);
    expect(restoredProjectCatalog(after)).toEqual(expect.arrayContaining([
      expect.objectContaining({ projectId: 'worker', rootPath: path.join(f.directory, f.worker) }),
      expect.objectContaining({ projectId: 'reviewer', rootPath: path.join(f.directory, f.review) }),
      expect.objectContaining({ projectId: 'original', rootPath: path.join(f.directory, 'unrelated-project') }),
    ]));
    expect(after.rows.find(row => row.key[0] === 'localProject' && row.key[1] === 'worker')?.value).toMatchObject({ future: { keep: true }, history: { preserved: 'opaque historical catalog' } });
    expect(after.metadata?.localProjects).toMatchObject({ worker: { rootPath: path.join(f.directory, f.worker), future: { keep: true } }, reviewer: { rootPath: path.join(f.directory, f.review) } });
    expect(after.rows.filter(row => row.key[0] !== 'localProject' || row.key[1] !== 'worker')).toEqual(before.rows.filter(row => row.key[0] !== 'localProject' || row.key[1] !== 'worker'));
    expect(f.sourceRoots.some(root => existsSync(root))).toBe(false);
  });

  it.each(['changed-row', 'untouched-envelope'] as const)('detects %s edits after relocation rather than accepting a stale recovery proof', async kind => {
    const f = await projects();
    let saved: RestoredProjectPathsSnapshot | undefined;
    await relocateRestoredProjectPaths(f.options(async snapshot => { saved = snapshot; }));
    await f.reopen();
    const flock = (await f.repo.openFlockDoc(getMachineFlockDocId(owner.workspaceId, owner.machineId))).flock;
    const id = kind === 'changed-row' ? 'worker' : 'original', key = machineFlockKeys.localProject(id as LocalProjectId);
    const previous = flock.get(key);
    if (!previous || typeof previous !== 'object' || Array.isArray(previous)) throw new Error('Missing synthetic project');
    flock.set(key, { ...previous, name: 'Newer edit' }, 1000001); flock.commit();
    if (kind === 'untouched-envelope') { flock.set(key, previous, 1000002); flock.commit(); }
    await f.repo.flush();
    await f.reopen();
    if (!saved) throw new Error('Missing project recovery proof');
    await expect(verifyRestoredProjectPaths(f, saved)).rejects.toThrow('did not persist');
  });

  it('does not rewrite either catalog if durable preservation fails', async () => {
    const f = await projects(), before = await readRestoredMachineCommands(f, owner);
    await expect(relocateRestoredProjectPaths(f.options(async () => { throw new Error('Synthetic record failure'); }))).rejects.toThrow('record failure');
    await f.reopen(); expect(await readRestoredMachineCommands(f, owner)).toEqual(before);
  });

  it.each(['metadata', 'flock'] as const)('rejects %s changes made during preservation without overwriting the new project', async kind => {
    const f = await projects();
    await expect(relocateRestoredProjectPaths(f.options(async () => {
      if (kind === 'metadata') await f.repo.upsertDocMeta(getMachineRoomId(owner.machineId), { name: 'Newer source observation' });
      else { f.flock.set(['localProject', 'worker'], { id: 'worker', name: 'Newer project', rootPath: path.join(f.directory, 'newer'), createdAtMs: 2 }, 1000000); f.flock.commit(); }
    }))).rejects.toThrow('changed during restore preservation');
    await f.reopen();
    const after = await readRestoredMachineCommands(f, owner);
    if (kind === 'metadata') expect(after.metadata?.name).toBe('Newer source observation');
    else expect(restoredProjectCatalog(after).find(row => row.projectId === 'worker')?.rootPath).toBe(path.join(f.directory, 'newer'));
  });

  it.each(['foreign-workspace', 'missing-project', 'unregistered', 'traversal', 'duplicate-id', 'duplicate-target', 'row-id', 'legacy-conflict', 'malformed-legacy', 'occupied-target', 'source-is-stage'] as const)('refuses %s before preservation or catalog changes', async kind => {
    const f = await projects(), options = f.options(async () => { throw new Error('Invalid relocation reached preservation'); });
    if (kind === 'foreign-workspace') options.relocations = [{ workspaceId: 'foreign', projectId: 'worker', relativePath: f.worker }];
    if (kind === 'missing-project') options.relocations = [{ workspaceId: owner.workspaceId, projectId: 'missing', relativePath: f.worker }];
    if (kind === 'unregistered') options.registeredWorktrees = [];
    if (kind === 'traversal') options.relocations = [{ workspaceId: owner.workspaceId, projectId: 'worker', relativePath: '../outside' }];
    if (kind === 'duplicate-id') options.relocations = [...f.relocations, ...f.relocations];
    if (kind === 'duplicate-target') options.relocations = [{ workspaceId: owner.workspaceId, projectId: 'worker', relativePath: f.worker }, { workspaceId: owner.workspaceId, projectId: 'reviewer', relativePath: f.worker }];
    if (kind === 'row-id') f.flock.set(['localProject', 'worker'], { id: 'foreign', name: 'Invalid', rootPath: path.join(f.sourceRoots[0], f.worker), createdAtMs: 1 });
    if (kind === 'legacy-conflict') await f.repo.upsertDocMeta(getMachineRoomId(owner.machineId), { localProjects: { worker: { id: 'worker', name: 'Conflicting', rootPath: path.join(f.directory, 'unrelated'), createdAtMs: 1 } } });
    if (kind === 'malformed-legacy') await f.repo.upsertDocMeta(getMachineRoomId(owner.machineId), { localProjects: ['invalid-record'] });
    if (kind === 'occupied-target') f.flock.set(['localProject', 'occupant'], { id: 'occupant', name: 'Keep', rootPath: path.join(f.directory, f.worker), createdAtMs: 1 });
    if (kind === 'source-is-stage') options.sourceRoots = [f.directory];
    f.flock.commit(); await f.repo.flush();
    const before = await readRestoredMachineCommands(f, owner);
    await expect(relocateRestoredProjectPaths(options)).rejects.not.toThrow('reached preservation');
    await f.reopen(); expect(await readRestoredMachineCommands(f, owner)).toEqual(before);
  });
});

describe('Copied-profile machine command retirement', () => {
  it('preserves raw records and completed configuration, retires every queue, then verifies real disk reopen', async () => {
    const f = await fixture(), before = await readRestoredMachineCommands(f, owner);
    let snapshot: RestoredMachineCommandsSnapshot | undefined;
    const result = await retireRestoredMachineCommands(f.options(async value => { snapshot = JSON.parse(JSON.stringify(value)); }));
    expect(result).toEqual({ commands: 3, providerSetups: 5, providerCancellations: 1, launchConfigs: 1, legacyCommands: 2 });
    expect(snapshot).toEqual(before);
    await f.reopen(); if (!snapshot) throw new Error('Missing recovery record');
    await verifyRestoredMachineCommands(f, snapshot);
    const handle = await f.repo.openFlockDoc(getMachineFlockDocId(owner.workspaceId, owner.machineId));
    expect(getMachineFlockAgentConfigs(readMachineFlockRowsFromFlock(handle.flock))).toEqual({ [f.config.id]: expect.objectContaining(f.config) });
    expect(handle.flock.get(['cmd', 'deleteLocalProject', 'completed'])).toMatchObject({ status: 'completed', opaqueReport: 'preserved' });
    expect(handle.flock.get(['opaque-future'])).toEqual({ nested: ['unchanged', { keep: true }] });
    const logger: Logger = { debug() {}, info() {}, trace() {}, warn() {}, error() {}, success() {}, setLevel() {}, child: () => logger, close: async () => {} };
    vi.spyOn(codexProfiles, 'getCodexProfileStore').mockReturnValue(new codexProfiles.CodexProfileStore(path.join(f.directory, 'synthetic-codex-profiles')));
    const manager = new ProviderSetupManager({ repo: f.repo, ...owner, logger, sync: { markMachineFlockDocDirty() {} }, execution: {
      getMachineAcpBinaryStatus: async () => { throw new Error('Old runtime installation was replayed'); },
      installMachineAcpBinary: async () => { throw new Error('Old download was replayed'); },
      refreshMachineAcpCapabilities: async () => { throw new Error('Old provider probe was replayed'); },
    } });
    try { await manager.kick(); } finally { manager.stop(); }
    expect(getMachineFlockProviderSetups(readMachineFlockRowsFromFlock(handle.flock))).toEqual({});
    expect(Object.keys(getMachineFlockAgentConfigs(readMachineFlockRowsFromFlock(handle.flock)))).toEqual([f.config.id]);
    await verifyRestoredMachineCommands(f, snapshot);
  });

  it('keeps every old control untouched when preservation fails', async () => {
    const f = await fixture(), before = await readRestoredMachineCommands(f, owner);
    await expect(retireRestoredMachineCommands(f.options(async () => { throw new Error('Synthetic preservation failure'); }))).rejects.toThrow('preservation failure');
    await f.reopen(); expect(await readRestoredMachineCommands(f, owner)).toEqual(before);
  });

  it('retires a causally observed command with a future clock without replaying it', async () => {
    const f = await fixture();
    f.flock.set(['cmd', 'deleteLocalProject', 'project'], { v: 1, requestedAt: 999999 }, 999999); f.flock.commit();
    let snapshot: RestoredMachineCommandsSnapshot | undefined;
    await retireRestoredMachineCommands(f.options(async value => { snapshot = value; }));
    await f.reopen(); if (!snapshot) throw new Error('Missing future-clock recovery record');
    await verifyRestoredMachineCommands(f, snapshot);
  });

  it.each(['metadata', 'flock'] as const)('rejects %s changes during preservation before retiring old commands', async change => {
    const f = await fixture();
    await expect(retireRestoredMachineCommands(f.options(async () => {
      if (change === 'metadata') await f.repo.upsertDocMeta(getMachineRoomId(owner.machineId), { name: 'newer machine' });
      else { f.flock.set(['opaque-future'], { newer: true }, 11); f.flock.commit(); }
    }))).rejects.toThrow('changed during restore preservation');
    expect((await readRestoredMachineCommands(f, owner)).rows.some(row => row.key[0] === 'providerSetup')).toBe(true);
  });

  it.each(['foreign-flock', 'machine-owner', 'provider-owner', 'requester', 'unknown-command', 'malformed-command'] as const)('refuses %s without changing its records', async kind => {
    const f = await fixture();
    if (kind === 'foreign-flock') await f.repo.openFlockDoc(getMachineFlockDocId(owner.workspaceId, 'another-machine' as MachineId));
    if (kind === 'machine-owner') await f.repo.upsertDocMeta(getMachineRoomId(owner.machineId), { ownerUserId: 'another-user' });
    if (kind === 'provider-owner') f.flock.set(['providerSetupCancellation', 'bad'], { v: 1, id: 'bad', machineId: 'another-machine', cancelledAt: 1 }, 11);
    if (kind === 'requester') f.flock.set(['cmd', 'archiveSession', 'archive'], { v: 1, requestedAt: 1, requestedBy: 'another-user' }, 11);
    if (kind === 'unknown-command') f.flock.set(['cmd', 'future-destructive-command', 'unknown'], { v: 99 }, 11);
    if (kind === 'malformed-command') f.flock.set(['cmd', 'deleteLocalProject', 'project'], { v: 99 }, 11);
    f.flock.commit(); await f.repo.flush();
    const rows = [...f.flock.scan()];
    await expect(retireRestoredMachineCommands(f.options(async () => { throw new Error('Preservation must not run for unknown ownership'); }))).rejects.toThrow();
    expect([...f.flock.scan()]).toEqual(rows);
  });

  it('does not invent machine metadata or a Flock document in an empty repo', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'studio-restored-commands-')); roots.push(directory);
    const store = new SqliteRepoStore({ path: path.join(directory, 'repo.sqlite3') }), repo = await LoroRepo.create({ storageAdapter: store.storage }); repos.add(repo);
    let snapshot: RestoredMachineCommandsSnapshot | undefined;
    expect(await retireRestoredMachineCommands({ ...owner, manager: { repo }, restoredAt: 10, preserve: async value => { snapshot = value; } })).toEqual({ commands: 0, providerSetups: 0, providerCancellations: 0, launchConfigs: 0, legacyCommands: 0 });
    expect(await repo.listFlockDoc()).toEqual([]); expect(await repo.getDocMeta(getMachineRoomId(owner.machineId))).toBeUndefined();
    if (!snapshot) throw new Error('Missing empty recovery record'); await verifyRestoredMachineCommands({ repo }, snapshot);
    vi.stubEnv('LODY_DATA_DIR', directory);
    let paths: RestoredProjectPathsSnapshot | undefined;
    expect(await relocateRestoredProjectPaths({ ...owner, manager: { repo }, sourceRoots: [path.join(directory, 'source')], registeredWorktrees: [], relocations: [], restoredAt: 10, preserve: async value => { paths = value; } })).toEqual({ projects: 0 });
    if (!paths) throw new Error('Missing empty project recovery record'); await verifyRestoredProjectPaths({ repo }, paths);
    expect(await repo.listFlockDoc()).toEqual([]); expect(await repo.getDocMeta(getMachineRoomId(owner.machineId))).toBeUndefined();
  });
});
