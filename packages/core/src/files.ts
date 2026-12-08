import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Regular, non-hidden files under dir (symlinks are not followed), as sorted forward-slash paths. */
export async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(dir, relative)));
    else if (entry.isFile()) out.push(relative);
  }
  return out.sort();
}

export const SCHEMA_FILE = 'config/content-schema.json';

/** The saved analysis, or an empty object when the project has none. */
export async function readSavedSchema(root: string): Promise<Record<string, any>> {
  try {
    return JSON.parse((await readFile(path.join(root, SCHEMA_FILE), 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    // Ignoring or overwriting a broken file would throw away the developer's decisions.
    throw new Error(`${SCHEMA_FILE} could not be read: ${(error as Error).message}. Fix or delete it.`);
  }
}

/** Writes only when something changed, so file watchers do not loop. */
export async function writeSchema(root: string, schema: object): Promise<void> {
  const file = path.join(root, SCHEMA_FILE);
  const next = `${JSON.stringify(schema, null, 2)}\n`;
  if ((await readFile(file, 'utf8').catch(() => '')) === next) return;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, next);
}
