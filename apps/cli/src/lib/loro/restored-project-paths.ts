import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { getMachineRoomId, machineFlockKeys, parseMachineFlockRow, type LocalProjectId } from '@lody/shared';
import { getLodyDataDir } from '@lody/shared/node/installation-profile';
import { readRestoredMachineCommands, type RestoredMachineCommandsSnapshot } from './restored-machine-commands';

type Manager = Parameters<typeof readRestoredMachineCommands>[0];
type Owner = Parameters<typeof readRestoredMachineCommands>[1];
const absolute = z.string().min(1).max(32768).refine(value => path.isAbsolute(value) && !value.includes('\0'));
export const RestoredManagedWorktreeSchema = z.string().regex(/^desktop-worktrees\/[a-fA-F0-9-]{36}\/(?:review|worker-[1-6])$/).refine(value => z.string().uuid().safeParse(value.split('/')[1]).success);
const projectIdentity = { workspaceId: z.string().min(1), projectId: z.string().min(1) };
export const RestoredProjectRelocationSchema = z.union([
  z.object({ ...projectIdentity, relativePath: RestoredManagedWorktreeSchema }).strict(),
  z.object({ ...projectIdentity, sourcePath: absolute, targetPath: absolute }).strict(),
]);
export type RestoredProjectRelocation = z.infer<typeof RestoredProjectRelocationSchema>;
export type RestoredProjectPathsSnapshot = RestoredMachineCommandsSnapshot & {
  targetDataRoot: string;
  installedDataRoot?: string;
  sourceRoots: string[];
  relocations: RestoredProjectRelocation[];
};

const pathKey = (value: string) => process.platform === 'win32' ? path.normalize(value).toLowerCase() : path.normalize(value);
const inside = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && !relative.split(path.sep).includes('..');
};
const project = (id: string, value: unknown) => {
  const raw = z.record(z.string(), z.json()).parse(value);
  const parsed = parseMachineFlockRow(machineFlockKeys.localProject(id as LocalProjectId), raw);
  if (!parsed || parsed.key[0] !== 'localProject') throw new Error('Restored project row identity is invalid');
  const identity = z.object({ id: z.literal(id), rootPath: absolute }).passthrough().parse(parsed.value);
  return { id, rootPath: identity.rootPath, raw };
};

/** Effective catalog without creating a Flock or resolving any source filesystem path. */
export function restoredProjectCatalog(snapshot: RestoredMachineCommandsSnapshot) {
  const entries = new Map<string, ReturnType<typeof project>>();
  const legacy = z.record(z.string().min(1), z.unknown()).parse(snapshot.metadata?.localProjects === undefined ? {} : snapshot.metadata.localProjects);
  for (const [id, value] of Object.entries(legacy)) entries.set(id, project(id, value));
  for (const row of snapshot.rows) if (row.key[0] === 'localProject') {
    if (row.key.length !== 2 || typeof row.key[1] !== 'string' || !row.key[1]) throw new Error('Restored project key is invalid');
    entries.set(row.key[1], project(row.key[1], row.value));
  }
  return [...entries.values()].map(entry => ({ workspaceId: snapshot.workspaceId, machineId: snapshot.machineId, projectId: entry.id, rootPath: entry.rootPath }));
}

function relocated(snapshot: RestoredProjectPathsSnapshot): RestoredMachineCommandsSnapshot {
  const { targetDataRoot, installedDataRoot, sourceRoots, relocations, ...original } = snapshot;
  const next = structuredClone(original);
  const catalog = restoredProjectCatalog(original);
  const byId = new Map(catalog.map(row => [row.projectId, row]));
  const owners = new Map<string, Set<string>>(), rowIndexes = new Map<string, number>();
  for (const row of catalog) { const key = pathKey(row.rootPath), ids = owners.get(key) ?? new Set<string>(); ids.add(row.projectId); owners.set(key, ids); }
  next.rows.forEach((row, index) => { if (row.key[0] === 'localProject' && typeof row.key[1] === 'string') rowIndexes.set(row.key[1], index); });
  const legacy = z.record(z.string(), z.unknown()).parse(next.metadata?.localProjects === undefined ? {} : next.metadata.localProjects);
  const targets = new Set<string>(), ids = new Set<string>();
  for (const plan of relocations) {
    RestoredProjectRelocationSchema.parse(plan);
    const managed = 'relativePath' in plan;
    const target = managed ? path.join(installedDataRoot ?? targetDataRoot, plan.relativePath) : plan.targetPath;
    const key = pathKey(target);
    if (plan.workspaceId !== snapshot.workspaceId || ids.has(plan.projectId) || targets.has(key)) throw new Error('Restored project relocation has duplicate or foreign ownership');
    ids.add(plan.projectId); targets.add(key);
    const before = byId.get(plan.projectId);
    if (!before) throw new Error('Restored project is missing from its catalog');
    if ([...(owners.get(key) ?? [])].some(id => id !== plan.projectId)) throw new Error('Restored target path belongs to another project');
    if (!managed && (sourceRoots.some(root => inside(root, plan.sourcePath) || inside(root, target)) ||
        inside(targetDataRoot, target) || (installedDataRoot && inside(installedDataRoot, target)))) {
      throw new Error('An external project cannot claim a private profile path');
    }
    const replace = (value: unknown) => {
      const previous = project(plan.projectId, value);
      const matchesSource = managed
        ? sourceRoots.some(root => pathKey(previous.rootPath) === pathKey(path.join(root, plan.relativePath)))
        : pathKey(previous.rootPath) === pathKey(plan.sourcePath);
      if (!matchesSource) throw new Error('Restored project path differs from its authenticated source');
      return { ...previous.raw, rootPath: target };
    };
    if (Object.hasOwn(legacy, plan.projectId)) legacy[plan.projectId] = replace(legacy[plan.projectId]);
    const index = rowIndexes.get(plan.projectId);
    if (index !== undefined) {
      const row = next.rows[index];
      if (!row) throw new Error('Restored project row index is invalid');
      next.rows[index] = { key: row.key, value: replace(row.value) };
    }
  }
  if (next.metadata?.localProjects !== undefined) next.metadata.localProjects = legacy;
  return next;
}

/** Caller owns authenticated stage/Git registration and must save this complete record first. */
export async function relocateRestoredProjectPaths(options: Owner & {
  manager: Manager; sourceRoots: readonly string[]; registeredWorktrees: readonly string[];
  relocations: readonly RestoredProjectRelocation[]; installedDataRoot?: string; restoredAt: number;
  preserve: (snapshot: RestoredProjectPathsSnapshot) => Promise<void>;
}) {
  const targetDataRoot = absolute.parse(getLodyDataDir());
  const sourceRoots = z.array(absolute).min(1).max(2).parse(options.sourceRoots);
  if (sourceRoots.some(root => pathKey(root) === pathKey(targetDataRoot))) throw new Error('Project relocation cannot modify its source profile');
  const registered = new Set(z.array(RestoredManagedWorktreeSchema).max(70000).parse(options.registeredWorktrees));
  const relocations = z.array(RestoredProjectRelocationSchema).max(70000).parse(options.relocations);
  if (relocations.some(plan => 'relativePath' in plan && !registered.has(plan.relativePath))) throw new Error('Restored project worktree is not registered in its archive');
  z.number().int().nonnegative().parse(options.restoredAt);
  const before = await readRestoredMachineCommands(options.manager, options);
  const installedDataRoot = absolute.optional().parse(options.installedDataRoot);
  const snapshot = { ...before, targetDataRoot, ...(installedDataRoot ? { installedDataRoot } : {}), sourceRoots, relocations };
  const after = relocated(snapshot);
  await options.preserve(structuredClone(snapshot));
  if (!isDeepStrictEqual(before, await readRestoredMachineCommands(options.manager, options))) throw new Error('Project catalog changed during restore preservation');
  if (before.flockDocId) {
    const flock = (await options.manager.repo.openFlockDoc(before.flockDocId)).flock;
    const ids = new Set(relocations.map(plan => plan.projectId));
    // Normal upsert normalizes away unknown fields and can join transport; preserve the copied row.
    for (const row of after.rows) if (row.key[0] === 'localProject' && typeof row.key[1] === 'string' && ids.has(row.key[1])) flock.set(machineFlockKeys.localProject(row.key[1] as LocalProjectId), z.json().parse(row.value), options.restoredAt);
    flock.commit();
  }
  if (!isDeepStrictEqual(before.metadata?.localProjects, after.metadata?.localProjects)) await options.manager.repo.upsertDocMeta(getMachineRoomId(options.machineId), { localProjects: z.json().parse(after.metadata?.localProjects) });
  await options.manager.repo.flush();
  return { projects: relocations.length };
}

/** Freshly reopened storage, never an in-memory write acknowledgement. */
export async function verifyRestoredProjectPaths(manager: Manager, snapshot: RestoredProjectPathsSnapshot): Promise<void> {
  if (pathKey(getLodyDataDir()) !== pathKey(snapshot.targetDataRoot)) throw new Error('Restored project verification belongs to another staged profile');
  const actual = await readRestoredMachineCommands(manager, snapshot), expected = relocated(snapshot);
  const changed = new Set(snapshot.relocations.map(plan => plan.projectId));
  // Flock assigns a new causal envelope to changed rows; unchanged envelopes must stay exact.
  for (const state of [actual, expected]) state.rows = state.rows.map(row => row.key[0] === 'localProject' && typeof row.key[1] === 'string' && changed.has(row.key[1]) ? { key: row.key, value: row.value } : row);
  if (!isDeepStrictEqual(actual, expected)) throw new Error('Restored project paths or retained catalog data did not persist');
}
