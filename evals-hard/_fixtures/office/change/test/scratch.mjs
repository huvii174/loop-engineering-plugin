import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Runs something on a copy of some folders of the office, and clears it away. */
export function onCopy(folders, run) {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'office-'));
  try {
    for (const folder of folders) cpSync(fileURLToPath(new URL(`../${folder}`, import.meta.url)), join(root, folder), { recursive: true });
    return run(root);
  } finally {
    rmSync(root, { recursive: true });
  }
}
