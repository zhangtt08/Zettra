import {
  collectScheduleIds, getScheduleRegistryFlockDocId, ScheduleRepository,
  ScheduleRegistryRowSchema, ScheduleTombstoneSchema, ScheduleDefinitionSchema,
  scheduleDefinitionFingerprint, manualScheduleRunKey, SCHEDULE_RUN_STATES,
  type ScheduleDocument, type WorkspaceId,
} from '@lody/shared';
import { z } from 'zod';
import type { LoroDocumentManager } from '../loro/doc';
import { listAliveRoomIds } from '../loro/repo-existence';
import type { ScheduleRun, ScheduleStore } from './schedule-store';

/** Discovery only. Never reconstruct an enabled Registry row from an orphan document. */
export async function listWorkspaceScheduleIds(
  manager: LoroDocumentManager,
  workspaceId: WorkspaceId
): Promise<string[]> {
  const registry = await manager.repo.openFlockDoc(getScheduleRegistryFlockDocId(workspaceId));
  return collectScheduleIds(await listAliveRoomIds(manager, () => true), registry.flock.scan());
}

export type RestoredScheduleSnapshot = {
  workspaceId: WorkspaceId;
  registry: Array<{ key: readonly unknown[]; value?: unknown }>;
  definitions: ScheduleDocument[];
  runs: ScheduleRun[];
  manualRuns: Array<ScheduleRun | undefined>;
};

const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,50}$/);
const manualRequest = z.object({ scheduleId: identifier, manualRunId: identifier, actorId: z.string().min(1), activationId: identifier, requestedAt: z.number().int().nonnegative().max(8_640_000_000_000_000) }).passthrough();
const terminalStates = new Set(['finished', 'failed', 'skipped']);

/** Only the isolated restore owner calls this; no scheduler or Agent is constructed. */
export async function retireRestoredSchedules(options: {
  manager: Pick<LoroDocumentManager, 'repo'>;
  store: ScheduleStore;
  workspaceId: WorkspaceId;
  userId: string;
  machineId: string;
  restorationId: string;
  restoredAt: number;
  preserve: (snapshot: RestoredScheduleSnapshot) => Promise<void>;
}) {
  const { manager, store, workspaceId, userId, machineId } = options;
  z.number().int().nonnegative().parse(options.restoredAt);
  const requestId = identifier.parse(`restore-${z.string().uuid().parse(options.restorationId)}`);
  const repository = new ScheduleRepository(manager.repo, workspaceId);
  const handle = await manager.repo.openFlockDoc(getScheduleRegistryFlockDocId(workspaceId));
  const registry = [...handle.flock.scan()];
  const deleted = new Set<string>();
  const rows = [];
  const manual = [];
  for (const entry of registry) {
    if (entry.key[0] === 'tombstone') {
      if (entry.key.length !== 2) throw new Error('Restored schedule tombstone key is invalid');
      const id = identifier.parse(entry.key[1]);
      if (ScheduleTombstoneSchema.parse(entry.value).actorId !== userId) throw new Error('Restored schedule owner is unknown');
      deleted.add(id);
    } else if (entry.key[0] === 'schedule') {
      const row = ScheduleRegistryRowSchema.parse(entry.value);
      if (entry.key.length !== 2 || entry.key[1] !== row.scheduleId || row.ownerId !== userId || row.machineId !== machineId) throw new Error('Restored schedule owner is unknown');
      rows.push(row);
    } else if (entry.key[0] === 'manual') {
      const request = manualRequest.parse(entry.value);
      if (entry.key.length !== 3 || entry.key[1] !== request.scheduleId || entry.key[2] !== request.manualRunId || request.actorId !== userId) throw new Error('Restored manual request owner is unknown');
      manual.push(request);
    }
  }
  const definitions: ScheduleDocument[] = [];
  for (const row of rows.filter(row => !deleted.has(row.scheduleId))) {
    const document = await repository.read(row.scheduleId);
    if (!document || document.definition.ownerId !== userId || document.definition.machineId !== machineId || scheduleDefinitionFingerprint(document) !== row.definitionFingerprint) throw new Error('Restored schedule definition is unavailable or uncommitted');
    definitions.push(document);
  }
  const runs = store.unfinished(workspaceId);
  for (const run of runs) {
    z.object({ runKey: z.string().regex(/^[a-f0-9]{64}$/), state: z.enum(SCHEDULE_RUN_STATES), manual: z.boolean(), sessionId: z.string().uuid(), userTurnId: z.string().uuid() }).passthrough().parse(run);
    const definition = ScheduleDefinitionSchema.parse(run.definition);
    if (run.workspaceId !== workspaceId || run.machineId !== machineId || definition.ownerId !== userId || definition.machineId !== machineId || definition.scheduleId !== run.scheduleId) throw new Error('Restored schedule run owner is unknown');
  }
  const manualRuns = manual.map(request => store.get(manualScheduleRunKey(request.scheduleId, request.manualRunId)));
  if (manualRuns.some(run => run && (run.workspaceId !== workspaceId || run.machineId !== machineId || run.definition.ownerId !== userId))) throw new Error('Restored manual run belongs to another workspace');
  await options.preserve(structuredClone({ workspaceId, registry, definitions, runs, manualRuns }));
  let paused = 0;
  for (const document of definitions) if (document.definition.enabled) {
    await repository.setEnabled({ scheduleId: document.definition.scheduleId, enabled: false, actorId: userId, now: options.restoredAt, activationId: requestId, requestId });
    ++paused;
  }
  let manualReceipts = 0;
  for (const request of manual) {
    const document = definitions.find(doc => doc.definition.scheduleId === request.scheduleId && doc.definition.activationId === request.activationId);
    if (!document) continue; // Orphan, deleted and obsolete activations remain inert, never republished.
    if (!store.get(manualScheduleRunKey(request.scheduleId, request.manualRunId))) ++manualReceipts;
    store.planManual(workspaceId, document, scheduleDefinitionFingerprint(document), request.manualRunId, request.requestedAt);
  }
  const unfinished = store.unfinished(workspaceId);
  for (const run of unfinished) store.transition(run.runKey, [run.state], { state: 'skipped', errorCode: 'PROFILE_RESTORED', retryAt: undefined });
  await manager.repo.flush();
  return { paused, manualReceipts, runs: unfinished.length };
}

/** Run after closing and reopening the actual stores, before acknowledging preparation. */
export async function verifyRestoredSchedules(manager: Pick<LoroDocumentManager, 'repo'>, store: ScheduleStore, snapshot: RestoredScheduleSnapshot): Promise<void> {
  const repository = new ScheduleRepository(manager.repo, snapshot.workspaceId);
  const rows = await repository.list();
  if (rows.some(row => row.enabled) || store.unfinished(snapshot.workspaceId).length) throw new Error('Restored schedule execution remains active');
  for (const original of snapshot.definitions) {
    const row = rows.find(row => row.scheduleId === original.definition.scheduleId);
    const document = await repository.read(original.definition.scheduleId);
    if (!row || !document || document.definition.enabled || row.definitionFingerprint !== scheduleDefinitionFingerprint(document)) throw new Error('Restored schedule pause was not persisted');
  }
  for (const entry of snapshot.registry) if (entry.key[0] === 'manual') {
    const request = manualRequest.parse(entry.value);
    if (!snapshot.definitions.some(doc => doc.definition.scheduleId === request.scheduleId && doc.definition.activationId === request.activationId)) continue;
    const run = store.get(manualScheduleRunKey(request.scheduleId, request.manualRunId));
    if (!run || !terminalStates.has(run.state)) throw new Error('Restored manual request has no terminal receipt');
  }
  for (const original of snapshot.runs) {
    const run = store.get(original.runKey);
    if (!run || run.state !== 'skipped' || run.errorCode !== 'PROFILE_RESTORED' || run.sessionId !== original.sessionId || run.userTurnId !== original.userTurnId) throw new Error('Restored schedule run was not retired');
  }
}
