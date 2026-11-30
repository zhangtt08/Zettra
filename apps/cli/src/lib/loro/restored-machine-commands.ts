import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  deleteMachineFlockRowFromFlock, getMachineFlockDocId, getMachineRoomId,
  parseMachineFlockDocId, parseMachineFlockKey, parseMachineFlockRow,
  type MachineFlockScanRow, type MachineFlockKey, type MachineId, type WorkspaceId,
} from '@lody/shared';
import type { LoroDocumentManager } from './doc';

type Owner = { workspaceId: WorkspaceId; machineId: MachineId; userId: string };
type Manager = Pick<LoroDocumentManager, 'repo'>;
export type RestoredMachineCommandsSnapshot = Owner & {
  metadata: Record<string, unknown> | null;
  flockDocId: string | null;
  rows: MachineFlockScanRow[];
};
const legacyFields = ['needToArchiveSessions', 'needToDeleteSessions'] as const;
const queue = z.record(z.string().min(1), z.unknown());
const ordered = (rows: Iterable<MachineFlockScanRow>) => structuredClone([...rows].filter(row => row.value !== undefined)).sort((a, b) => JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));

function retirementKey(row: MachineFlockScanRow, owner: Owner): MachineFlockKey | undefined {
  const family = row.key[0];
  if (!['cmd', 'providerSetup', 'providerSetupCancellation', 'sessionLaunchConfig'].includes(String(family))) return;
  const parsed = parseMachineFlockKey(row.key), value = parseMachineFlockRow(row.key, row.value);
  if (!parsed || !value) throw new Error('Restored machine command is invalid or unsupported');
  const fields = z.record(z.string(), z.unknown()).parse(row.value);
  if (fields.requestedBy !== undefined && fields.requestedBy !== owner.userId) throw new Error('Restored machine command requester is unknown');
  if (family === 'providerSetup' || family === 'providerSetupCancellation') {
    if (fields.machineId !== owner.machineId) throw new Error('Restored provider setup belongs to another machine');
    if (family === 'providerSetup') z.object({ machineId: z.literal(owner.machineId) }).passthrough().parse(fields.config);
  }
  // Completed cleanup reports are passive evidence, never work to replay.
  if (parsed.kind === 'deleteLocalProjectCommand' && fields.status === 'completed') return;
  return parsed.key;
}

function restoreRetirementKey(row: MachineFlockScanRow, owner: Owner, retireAgentBindings: boolean) {
  if (retireAgentBindings && ['agentConfig', 'acpCapability', 'acpModelCapability'].includes(String(row.key[0]))) {
    const parsed = parseMachineFlockKey(row.key);
    if (!parsed) throw new Error('Restored Agent binding identity is invalid');
    return parsed.key;
  }
  return retirementKey(row, owner);
}

/** Read offline copied stores only. No room join, watcher, command manager or process owner. */
export async function readRestoredMachineCommands(manager: Manager, owner: Owner): Promise<RestoredMachineCommandsSnapshot> {
  z.string().min(1).parse(owner.machineId); z.string().min(1).parse(owner.userId);
  const docId = getMachineFlockDocId(owner.workspaceId, owner.machineId);
  let exists = false;
  for (const entry of await manager.repo.listFlockDoc()) {
    if (entry.deleted) continue;
    const parsed = parseMachineFlockDocId(entry.flockDocId);
    if (!parsed && entry.flockDocId.includes(':mf:')) throw new Error('Restored machine Flock identity is invalid');
    if (!parsed) continue;
    if (entry.flockDocId !== docId) throw new Error('Restored machine Flock owner is unknown');
    exists = true;
  }
  const machine = await manager.repo.getDocMeta(getMachineRoomId(owner.machineId));
  const metadata = machine?.meta ? z.object({ id: z.literal(owner.machineId), ownerUserId: z.literal(owner.userId).optional() }).passthrough().parse(machine.meta) : null;
  if (metadata) for (const field of legacyFields) if (metadata[field] !== undefined) queue.parse(metadata[field]);
  const rows = exists ? ordered((await manager.repo.openFlockDoc(docId)).flock.scan()) : [];
  for (const row of rows) retirementKey(row, owner);
  return structuredClone({ workspaceId: owner.workspaceId, machineId: owner.machineId, userId: owner.userId, metadata, flockDocId: exists ? docId : null, rows });
}

/** Caller holds the sole authenticated-stage Host lease and durably saves this snapshot first. */
export async function retireRestoredMachineCommands(options: Owner & {
  manager: Manager; restoredAt: number;
  retireAgentBindings?: boolean;
  preserve: (snapshot: RestoredMachineCommandsSnapshot) => Promise<void>;
}) {
  z.number().int().nonnegative().parse(options.restoredAt);
  const snapshot = await readRestoredMachineCommands(options.manager, options);
  await options.preserve(structuredClone(snapshot));
  const current = await readRestoredMachineCommands(options.manager, options);
  if (!isDeepStrictEqual(current, snapshot)) throw new Error('Machine commands changed during restore preservation');
  const keys = snapshot.rows.flatMap(row => { const key = restoreRetirementKey(row, options, options.retireAgentBindings === true); return key ? [key] : []; });
  if (snapshot.flockDocId) {
    const handle = await options.manager.repo.openFlockDoc(snapshot.flockDocId);
    for (const key of keys) if (!deleteMachineFlockRowFromFlock(handle.flock, key, options.restoredAt)) throw new Error('Restored machine command was not retired');
  }
  const patch: { needToArchiveSessions?: {}; needToDeleteSessions?: {}; acpCapabilities?: {} } = {};
  let legacyCommands = 0;
  if (snapshot.metadata) for (const field of legacyFields) {
    const entries = snapshot.metadata[field] === undefined ? {} : queue.parse(snapshot.metadata[field]);
    if (Object.keys(entries).length) { legacyCommands += Object.keys(entries).length; patch[field] = {}; }
  }
  if (options.retireAgentBindings && snapshot.metadata?.acpCapabilities !== undefined) patch.acpCapabilities = {};
  if (Object.keys(patch).length) await options.manager.repo.upsertDocMeta(getMachineRoomId(options.machineId), patch);
  await options.manager.repo.flush();
  return {
    commands: keys.filter(key => key[0] === 'cmd').length,
    providerSetups: keys.filter(key => key[0] === 'providerSetup').length,
    providerCancellations: keys.filter(key => key[0] === 'providerSetupCancellation').length,
    launchConfigs: keys.filter(key => key[0] === 'sessionLaunchConfig').length,
    ...(options.retireAgentBindings ? { agentBindings: keys.filter(key => key[0] === 'agentConfig').length } : {}),
    legacyCommands,
  };
}

/** Invoke on a freshly reopened repo, after all original store owners have closed. */
export async function verifyRestoredMachineCommands(manager: Manager, snapshot: RestoredMachineCommandsSnapshot, retireAgentBindings = false): Promise<void> {
  const after = await readRestoredMachineCommands(manager, snapshot);
  const expected = structuredClone(snapshot);
  expected.rows = expected.rows.filter(row => !restoreRetirementKey(row, snapshot, retireAgentBindings));
  if (expected.metadata) for (const field of legacyFields) {
    if (expected.metadata[field] !== undefined && Object.keys(queue.parse(expected.metadata[field])).length) expected.metadata[field] = {};
  }
  if (retireAgentBindings && expected.metadata?.acpCapabilities !== undefined) expected.metadata.acpCapabilities = {};
  if (!isDeepStrictEqual(after, expected)) throw new Error('Restored machine command retirement or retained configuration was not persisted');
}
