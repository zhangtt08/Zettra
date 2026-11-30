import { readProcessTable } from '@/monitor/process-table';
import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { Effect, Layer } from 'effect';
import { InboxRecoveryProbe, provesResourcesGone, windowsJobPattern } from '../inbox/recovery';

const ownedWindowsJobGone = (job: string): Promise<boolean> => {
  const current = process.env.ZETTRA_OWNED_JOB;
  const probe = process.env.ZETTRA_JOB_PROBE;
  if (process.platform !== 'win32' || process.env.LODY_DESKTOP_NATIVE_CONFIG !== '1' ||
      !current || current === job || !windowsJobPattern.test(current) || !windowsJobPattern.test(job) ||
      current.slice(0, 64) !== job.slice(0, 64) || !probe || !isAbsolute(probe)) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(probe, ['--probe-owned-job', job], { windowsHide: true, timeout: 3000 }, (error) => resolve(!error));
  });
};

export const inboxRecoveryProbeLayer = Layer.succeed(InboxRecoveryProbe, {
  released: Effect.fn('InboxRecoveryProbe.released')(function* (identity) {
    if (identity.complete !== true || !identity.roots.length) return false;
    if (identity.platform === 'win32') {
      const job = identity.windowsJob;
      return job ? yield* Effect.promise(() => ownedWindowsJobGone(job)) : false;
    }
    const snapshot = yield* Effect.tryPromise({
      try: () => readProcessTable(identity.platform),
      catch: (cause) => cause,
    });
    return provesResourcesGone(identity, snapshot);
  }),
});
