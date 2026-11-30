// Modified for Agent Studio: real Windows access checks and deterministic recovery coverage.
import { Effect, Result, Fiber, Exit, Cause } from 'effect';
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  statSync,
  chmodSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  readdirSync,
  existsSync,
  realpathSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { Bytes } from '@lody/e2ee-core/protocol';
import { makeCliE2eeCustody, type MachineKeyring } from '../src/lib/e2ee/custody';
import { runCommandOk } from '@lody/shared/node/process';
import { platformLayer } from '../src/platform/process-options';
const genesis = Result.getOrThrow(Bytes.genesisHash(new Uint8Array(32).fill(7)));

function removeFixture(directory: string) {
  const resolved = realpathSync.native(directory);
  expect(dirname(resolved)).toBe(realpathSync.native(tmpdir()));
  expect(basename(resolved)).toMatch(/^machine-/);
  rmSync(resolved, { recursive: true, force: true });
}

function icacls(file: string, ...args: string[]) {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !isAbsolute(systemRoot)) throw new Error('Missing Windows system directory');
  return runCommandOk({
    command: join(systemRoot, 'System32/icacls.exe'),
    args: [file, ...args],
    timeout: 5000,
    maxOutputBytes: 4096,
  }).pipe(Effect.provide(platformLayer({})));
}

function grantNonOwnerRead(file: string) {
  if (process.platform !== 'win32')
    return Effect.sync(() => chmodSync(file, statSync(file).isDirectory() ? 0o755 : 0o644));
  return icacls(file, '/grant', '*S-1-1-0:(R)').pipe(Effect.asVoid);
}

function readAccess(file: string) {
  if (process.platform !== 'win32') return Effect.sync(() => String(statSync(file).mode & 0o777));
  return icacls(file).pipe(Effect.map((output) => output.stdout.toString('utf8')));
}

describe('machine E2EE custody', () => {
  it('selects file protection without a keyring and reopens the same machine identity', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'machine-custody-'));
    const keyring: MachineKeyring = async () => {
      throw new Error('synthetic unavailable');
    };
    try {
      const before = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const custody = yield* makeCliE2eeCustody({ directory, keyring });
            expect(custody.protection).toBe('file');
            return (yield* custody.createDevice(genesis)).publicKey.toBytes();
          })
        )
      );
      if (process.platform !== 'win32')
        expect(statSync(join(directory, 'kek.safe-storage')).mode & 0o777).toBe(0o600);
      const after = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const custody = yield* makeCliE2eeCustody({
              directory,
              keyring: async () => {
                throw new Error('must not switch');
              },
            });
            expect(custody.protection).toBe('file');
            return (yield* custody.openDevice(genesis)).publicKey.toBytes();
          })
        )
      );
      expect(after).toEqual(before);
      await Effect.runPromise(grantNonOwnerRead(join(directory, 'kek.safe-storage')));
      const result = await Effect.runPromise(
        Effect.scoped(Effect.result(makeCliE2eeCustody({ directory, keyring })))
      );
      expect(Result.isFailure(result)).toBe(true);
    } finally {
      removeFixture(directory);
    }
  });

  it('refuses non-owner access on a nonempty directory without repairing or replacing originals', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'machine-existing-access-'));
    try {
      writeFileSync(join(directory, 'original'), 'SYNTHETIC_ORIGINAL', { mode: 0o600 });
      await Effect.runPromise(grantNonOwnerRead(directory));
      const beforeAccess = await Effect.runPromise(readAccess(directory));
      const result = await Effect.runPromise(
        Effect.scoped(Effect.result(makeCliE2eeCustody({ directory })))
      );
      expect(Result.isFailure(result)).toBe(true);
      expect(readdirSync(directory)).toEqual(['original']);
      expect(readFileSync(join(directory, 'original'), 'utf8')).toBe('SYNTHETIC_ORIGINAL');
      expect(await Effect.runPromise(readAccess(directory))).toBe(beforeAccess);
    } finally {
      removeFixture(directory);
    }
  });

  it.runIf(process.platform === 'win32')(
    'refuses a foreign owner without changing user-only access or key bytes',
    async () => {
      const directory = mkdtempSync(join(tmpdir(), 'machine-foreign-owner-'));
      const keyring: MachineKeyring = async () => {
        throw new Error('synthetic unavailable');
      };
      try {
        await Effect.runPromise(Effect.scoped(makeCliE2eeCustody({ directory, keyring })));
        const file = join(directory, 'kek.safe-storage');
        const original = readFileSync(file);
        const access = await Effect.runPromise(readAccess(file));
        await Effect.runPromise(icacls(file, '/setowner', '*S-1-5-18'));
        const result = await Effect.runPromise(
          Effect.scoped(Effect.result(makeCliE2eeCustody({ directory, keyring })))
        );
        expect(Result.isFailure(result)).toBe(true);
        expect(await Effect.runPromise(readAccess(file))).toBe(access);
        expect(readFileSync(file)).toEqual(original);
      } finally {
        removeFixture(directory);
      }
    }
  );

  it('refuses a symlink KEK and never downgrades an existing OS-protected custody', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'machine-keyring-'));
    const secrets = new Map<string, string>();
    let locked = false;
    const keyring: MachineKeyring = async (account) => ({
      getPassword: async () => {
        if (locked) throw new Error('locked');
        return secrets.get(account);
      },
      setPassword: async (value) => {
        if (locked) throw new Error('locked');
        secrets.set(account, value);
      },
      deleteCredential: async () => {
        secrets.delete(account);
      },
    });
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const custody = yield* makeCliE2eeCustody({ directory, keyring });
            expect(custody.protection).toBe('os-keystore');
            yield* custody.createDevice(genesis);
          })
        )
      );
      const original = readFileSync(join(directory, 'kek.safe-storage'));
      locked = true;
      expect(
        Result.isFailure(
          await Effect.runPromise(
            Effect.scoped(Effect.result(makeCliE2eeCustody({ directory, keyring })))
          )
        )
      ).toBe(true);
      expect(readFileSync(join(directory, 'protection'), 'utf8')).toBe('os-keystore');
      expect(readFileSync(join(directory, 'kek.safe-storage'))).toEqual(original);
      locked = false;
      renameSync(join(directory, 'kek.safe-storage'), join(directory, 'original'));
      symlinkSync(join(directory, 'original'), join(directory, 'kek.safe-storage'));
      expect(
        Result.isFailure(
          await Effect.runPromise(
            Effect.scoped(Effect.result(makeCliE2eeCustody({ directory, keyring })))
          )
        )
      ).toBe(true);
    } finally {
      removeFixture(directory);
    }
  });
  it('preserves originals when a KEK or selected protection is missing', async () => {
    for (const missing of ['kek.safe-storage', 'protection']) {
      const directory = mkdtempSync(join(tmpdir(), 'machine-loss-'));
      const keyring: MachineKeyring = async () => {
        throw new Error('synthetic unavailable');
      };
      try {
        await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const custody = yield* makeCliE2eeCustody({ directory, keyring });
              yield* custody.createDevice(genesis);
            })
          )
        );
        const originals = new Map(
          readdirSync(directory)
            .filter((name) => name.endsWith('.device'))
            .map((name) => [name, readFileSync(join(directory, name))])
        );
        unlinkSync(join(directory, missing));
        const result = await Effect.runPromise(
          Effect.scoped(Effect.result(makeCliE2eeCustody({ directory, keyring })))
        );
        expect(Result.isFailure(result)).toBe(true);
        expect(existsSync(join(directory, missing))).toBe(false);
        for (const [name, bytes] of originals)
          expect(readFileSync(join(directory, name))).toEqual(bytes);
      } finally {
        removeFixture(directory);
      }
    }
  });
});

// Keyring timing is modeled below; real Windows DACL policy is exercised above.
import { it as effectIt } from '@effect/vitest';
import { TestClock } from 'effect/testing';
import { FakeProcessTable } from '@lody/shared/node/process-testing';
import {
  squashProcessFailure,
  ProcessCleanupFailed,
  ProcessReleaseFailed,
} from '@lody/shared/node/process';

effectIt.effect(
  'resumes empty interrupted ACL initialization but only verifies populated custody',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'machine-acl-interrupted-'));
    const keyring: MachineKeyring = async () => {
      throw new Error('synthetic unavailable');
    };
    return Effect.gen(function* () {
      const interrupted = yield* Effect.exit(
        Effect.scoped(
          makeCliE2eeCustody({
            directory,
            keyring,
            directoryAcl: (_directory, initialize) => {
              expect(initialize).toBe(true);
              return Effect.interrupt;
            },
          })
        )
      );
      expect(Exit.isFailure(interrupted)).toBe(true);
      if (Exit.isFailure(interrupted))
        expect(interrupted.cause.reasons.some(Cause.isInterruptReason)).toBe(true);
      expect(readdirSync(directory)).toEqual([]);
      const before = yield* Effect.scoped(
        Effect.gen(function* () {
          const custody = yield* makeCliE2eeCustody({
            directory,
            keyring,
            directoryAcl: (_directory, initialize) => {
              expect(initialize).toBe(true);
              return Effect.void;
            },
          });
          return (yield* custody.createDevice(genesis)).publicKey.toBytes();
        })
      );
      const after = yield* Effect.scoped(
        Effect.gen(function* () {
          const custody = yield* makeCliE2eeCustody({
            directory,
            keyring,
            directoryAcl: (_directory, initialize) => {
              expect(initialize).toBe(false);
              return Effect.void;
            },
          });
          return (yield* custody.openDevice(genesis)).publicKey.toBytes();
        })
      );
      expect(after).toEqual(before);
    }).pipe(Effect.ensuring(Effect.sync(() => removeFixture(directory))));
  }
);

effectIt.effect(
  'ends a timed-out keyring process before first creation selects file protection',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'machine-keyring-timeout-'));
    const table = new FakeProcessTable('linux');
    const started = Promise.withResolvers<void>();
    let pid = -1;
    const input: string[] = [];
    const nodeProcess = {
      ...table.api,
      spawn: (...args: Parameters<typeof table.api.spawn>) => {
        const child = table.api.spawn(...args);
        child.stdin!.on('data', (bytes) => input.push(String(bytes)));
        if (pid === -1) {
          pid = child.pid!;
          started.resolve();
        } else
          queueMicrotask(() => {
            child.stdout!.emit('data', Buffer.from('null'));
            table.exitOnItsOwn(child.pid!);
          });
        return child;
      },
    };
    return Effect.gen(function* () {
      const opening = yield* Effect.forkChild(
        Effect.scoped(
          Effect.gen(function* () {
            const custody = yield* makeCliE2eeCustody({
              directoryAcl: () => Effect.void,
              directory,
              nodeProcess,
            });
            expect(table.isAlive(pid)).toBe(false);
            expect(custody.protection).toBe('file');
            return (yield* custody.createDevice(genesis)).publicKey.toBytes();
          })
        )
      );
      yield* Effect.promise(() => started.promise);
      yield* TestClock.adjust('10 seconds');
      const identity = yield* Fiber.join(opening);
      expect(input.join('')).toContain('"operation":"set"');
      expect(table.spawned[0]!.args.join(' ')).not.toContain('probe:');
      const reopened = yield* Effect.scoped(
        Effect.gen(function* () {
          const custody = yield* makeCliE2eeCustody({
            directoryAcl: () => Effect.void,
            directory,
            keyring: async () => {
              throw new Error('must not probe');
            },
          });
          return (yield* custody.openDevice(genesis)).publicKey.toBytes();
        })
      );
      expect(reopened).toEqual(identity);
    }).pipe(Effect.ensuring(Effect.sync(() => removeFixture(directory))));
  }
);

effectIt.effect(
  'retains a failed keyring process owner and refuses file fallback when termination fails',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'machine-unreleased-'));
    const table = new FakeProcessTable('linux');
    table.queueSpawn({ ignores: ['SIGTERM', 'SIGKILL'] });
    const started = Promise.withResolvers<void>();
    let pid = -1;
    const nodeProcess = {
      ...table.api,
      spawn: (...args: Parameters<typeof table.api.spawn>) => {
        const child = table.api.spawn(...args);
        pid = child.pid!;
        started.resolve();
        return child;
      },
    };
    return Effect.gen(function* () {
      const operation = yield* Effect.forkChild(
        Effect.exit(
          Effect.scoped(
            makeCliE2eeCustody({ directoryAcl: () => Effect.void, directory, nodeProcess })
          )
        )
      );
      yield* Effect.promise(() => started.promise);
      yield* TestClock.adjust('30 seconds');
      const result = yield* Fiber.join(operation);
      expect(Exit.isFailure(result)).toBe(true);
      if (Exit.isFailure(result)) {
        const failure = squashProcessFailure(result.cause);
        expect(failure).toBeInstanceOf(ProcessCleanupFailed);
        if (failure instanceof ProcessCleanupFailed)
          expect(failure.releases[0]).toBeInstanceOf(ProcessReleaseFailed);
      }
      expect(existsSync(join(directory, 'protection'))).toBe(false);
      expect(table.isAlive(pid)).toBe(true);
      table.exitOnItsOwn(pid);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          table.exitOnItsOwn(pid);
          removeFixture(directory);
        })
      )
    );
  }
);

effectIt.effect(
  'queues concurrent opens without blocking the owner awaiting a keyring operation',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'machine-concurrent-'));
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    const original = DatabaseSync.prototype.exec;
    const observe = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: DatabaseSync,
      sql: string
    ) {
      try {
        return original.call(this, sql);
      } catch (error) {
        if ((error as { errcode?: number }).errcode === 5) waiting.resolve();
        throw error;
      }
    });
    return Effect.gen(function* () {
      const first = yield* Effect.forkChild(
        Effect.scoped(
          Effect.gen(function* () {
            const custody = yield* makeCliE2eeCustody({
              directoryAcl: () => Effect.void,
              directory,
              keyring: async () => {
                entered.resolve();
                await release.promise;
                throw new Error('unavailable');
              },
            });
            return custody.protection;
          })
        )
      );
      yield* Effect.promise(() => entered.promise);
      const second = yield* Effect.forkChild(
        Effect.scoped(
          Effect.gen(function* () {
            const custody = yield* makeCliE2eeCustody({
              directoryAcl: () => Effect.void,
              directory,
              keyring: async () => {
                throw new Error('must not reselect');
              },
            });
            return custody.protection;
          })
        )
      );
      yield* Effect.promise(() => waiting.promise);
      release.resolve();
      expect(yield* Fiber.join(first)).toBe('file');
      yield* TestClock.adjust('100 millis');
      expect(yield* Fiber.join(second)).toBe('file');
      expect(readFileSync(join(directory, 'protection'), 'utf8')).toBe('file');
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          release.resolve();
          observe.mockRestore();
          removeFixture(directory);
        })
      )
    );
  }
);

effectIt.effect(
  'an existing OS custody times out without replacing its selector, KEK or device',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'machine-os-timeout-'));
    const secrets = new Map<string, string>();
    const keyring: MachineKeyring = async (account) => ({
      getPassword: async () => secrets.get(account),
      setPassword: async (value) => {
        secrets.set(account, value);
      },
      deleteCredential: async () => {
        secrets.delete(account);
      },
    });
    const table = new FakeProcessTable('linux');
    const started = Promise.withResolvers<void>();
    let pid = -1;
    const nodeProcess = {
      ...table.api,
      spawn: (...args: Parameters<typeof table.api.spawn>) => {
        const child = table.api.spawn(...args);
        pid = child.pid!;
        started.resolve();
        return child;
      },
    };
    return Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const custody = yield* makeCliE2eeCustody({
            directoryAcl: () => Effect.void,
            directory,
            keyring,
          });
          yield* custody.createDevice(genesis);
        })
      );
      const originals = new Map(
        readdirSync(directory)
          .filter(
            (name) =>
              name === 'protection' || name === 'kek.safe-storage' || name.endsWith('.device')
          )
          .map((name) => [name, readFileSync(join(directory, name))])
      );
      const opening = yield* Effect.forkChild(
        Effect.scoped(
          Effect.result(
            makeCliE2eeCustody({ directoryAcl: () => Effect.void, directory, nodeProcess })
          )
        )
      );
      yield* Effect.promise(() => started.promise);
      yield* TestClock.adjust('10 seconds');
      const result = yield* Fiber.join(opening);
      expect(Result.isFailure(result)).toBe(true);
      expect(table.isAlive(pid)).toBe(false);
      for (const [name, bytes] of originals)
        expect(readFileSync(join(directory, name))).toEqual(bytes);
      expect(readFileSync(join(directory, 'protection'), 'utf8')).toBe('os-keystore');
    }).pipe(Effect.ensuring(Effect.sync(() => removeFixture(directory))));
  }
);

effectIt.effect('cancels a pending probe without publishing file protection', () => {
  const directory = mkdtempSync(join(tmpdir(), 'machine-cancel-probe-'));
  const table = new FakeProcessTable('linux');
  const started = Promise.withResolvers<void>();
  let pid = -1;
  const nodeProcess = {
    ...table.api,
    spawn: (...args: Parameters<typeof table.api.spawn>) => {
      const child = table.api.spawn(...args);
      pid = child.pid!;
      started.resolve();
      return child;
    },
  };
  return Effect.gen(function* () {
    const opening = yield* Effect.forkChild(
      Effect.scoped(makeCliE2eeCustody({ directoryAcl: () => Effect.void, directory, nodeProcess }))
    );
    yield* Effect.promise(() => started.promise);
    yield* Fiber.interrupt(opening);
    const result = yield* Fiber.await(opening);
    expect(Exit.isFailure(result)).toBe(true);
    expect(table.isAlive(pid)).toBe(false);
    expect(existsSync(join(directory, 'protection'))).toBe(false);
  }).pipe(Effect.ensuring(Effect.sync(() => removeFixture(directory))));
});
