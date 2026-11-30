// Measurement hygiene: a headless bridge has no kill-on-close job, so its ACP grandchildren outlive the host.
// Only processes reachable from a pid this measurement spawned are ever signalled.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

export async function ownedDescendants(rootPid) {
  let rows;
  try {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress'], { maxBuffer: 1 << 24, windowsHide: true });
    const parsed = JSON.parse(stdout);
    rows = Array.isArray(parsed) ? parsed : [parsed];
  } catch { return []; }
  const byParent = new Map();
  for (const row of rows) {
    if (!row || typeof row.ProcessId !== 'number') continue;
    const list = byParent.get(row.ParentProcessId) ?? [];
    list.push(row.ProcessId);
    byParent.set(row.ParentProcessId, list);
  }
  const found = [], stack = [rootPid];
  while (stack.length) for (const child of byParent.get(stack.pop()) ?? []) { found.push(child); stack.push(child); }
  return found;
}

export async function killOwnedTree(rootPid) {
  const killed = [];
  for (const pid of await ownedDescendants(rootPid)) {
    try { process.kill(pid); killed.push(pid); } catch { /* already exited */ }
  }
  return killed;
}
