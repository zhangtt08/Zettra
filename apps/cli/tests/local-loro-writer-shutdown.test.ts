import { Effect } from 'effect';
import { expect, it } from 'vitest';
import { closeProcessLocalLoroWriterLegacy, getProcessLocalLoroWriterLegacy } from '@lody/shared/local-loro-writer/legacy';
import { stopLocalLoroDataPlaneServer } from '../src/lib/local-loro-data-plane-server';

it('retiring socket admission keeps the application writer usable for final document persistence', async () => {
  const owner = getProcessLocalLoroWriterLegacy();
  try {
    await stopLocalLoroDataPlaneServer();
    expect(owner.isReleased()).toBe(false);
    await expect(owner.executeEffect(Effect.succeed('last document saved'))).resolves.toBe('last document saved');
  } finally { await closeProcessLocalLoroWriterLegacy(); }
  expect(owner.isReleased()).toBe(true);
});
