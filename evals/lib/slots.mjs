// A limit on live sessions across every eval running on this Mac: each one
// holds about 200 MB, and the owner is using the machine too.
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function take(slot) {
  try {
    writeFileSync(slot, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    try { if (!alive(Number(readFileSync(slot, 'utf8')))) unlinkSync(slot); } catch { /* released meanwhile */ }
    return false;
  }
}

export async function withSlot(shared, limit, work) {
  let held = null;
  while (!held) {
    for (let i = 1; i <= limit && !held; i++) {
      const slot = path.join(shared, 'queue', `session-${i}`);
      if (take(slot)) held = slot;
    }
    if (!held) await new Promise((r) => setTimeout(r, 500));
  }
  try { return await work(); } finally { unlinkSync(held); }
}
