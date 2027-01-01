import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import { CANARY } from './fixtures.js';

/** The canary as it could appear in text: raw, and as it would appear inside a JSON string. */
function needles(canary: string): string[] {
  return [...new Set([canary, JSON.stringify(canary).slice(1, -1)])];
}

export function containsCanary(text: string, canary: string = CANARY): boolean {
  return needles(canary).some((needle) => text.includes(needle));
}

/**
 * Relative paths of every file under `root` whose NAME or CONTENT holds the canary, raw or JSON-escaped. `[]` if
 * the root does not exist. A scanner that cannot fail proves nothing, so a test plants a canary and expects a hit.
 */
export async function filesContaining(root: string, canary: string = CANARY): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { recursive: true, withFileTypes: true });
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return [];
    throw error;
  }
  const hits: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const name = relative(root, path).split(sep).join('/');
    // Read as bytes and decode latin1 so that no byte sequence can hide from the scan.
    const content = (await readFile(path)).toString('latin1');
    if (containsCanary(name, canary) || containsCanary(content, canary)) hits.push(name);
  }
  return hits.sort();
}
