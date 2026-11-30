import { writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

export async function writeState(file, raw, { replace = rename, wait = setTimeout } = {}) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, raw, { mode: 0o600 });
    for (let attempt = 0; ; ++attempt) {
      try { await replace(temporary, file); break; }
      catch (error) {
        // Windows readers/antivirus can briefly deny replacement; never unlink the old state.
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 4) throw error;
        await wait(20 * 2 ** attempt);
      }
    }
  } finally { await rm(temporary, { force: true }); }
}
