import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CONFIG_FILE, SCHEMA_FILE, listFiles, loadConfig, readSavedSchema } from '@nextpresswp/core';
import { build } from '@nextpresswp/generator';
import { assertSiteSchema } from '@nextpresswp/schema';

export interface Problem {
  level: 'error' | 'warn';
  message: string;
  file?: string;
  fix?: string;
}

export interface Report {
  problems: Problem[];
  /** Checks that could not run, so "no errors" never implies they passed. */
  skipped: string[];
}

/** Everything in the design folder is published, so these must not be there. */
const PRIVATE_FILES = /\.(pem|key|p12|pfx|sql|sqlite|bak|zip|env)$|(^|\/)(id_rsa|credentials)(\.|$)/i;

function phpLint(files: Map<string, Buffer>): Promise<Problem[] | null> {
  if (spawnSync('php', ['--version'], { stdio: 'ignore' }).status !== 0) return Promise.resolve(null);
  return (async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'nextpress-lint-'));
    const problems: Problem[] = [];
    try {
      let i = 0;
      for (const [name, data] of files) {
        if (!name.endsWith('.php')) continue;
        const target = path.join(dir, `${i++}.php`);
        await writeFile(target, data);
        const result = spawnSync('php', ['-l', target], { encoding: 'utf8' });
        if (result.status !== 0) problems.push({ level: 'error', file: name, message: `PHP syntax error: ${result.stdout.trim()}` });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    return problems;
  })();
}

/** Read-only: nothing in the project is written. */
export async function validate(root: string): Promise<Report> {
  const problems: Problem[] = [];
  const skipped: string[] = [];
  const error = (message: string, file?: string, fix?: string) => problems.push({ level: 'error', message, file, fix });
  const warn = (message: string, file?: string, fix?: string) => problems.push({ level: 'warn', message, file, fix });

  let config;
  try {
    config = await loadConfig(root);
  } catch (e) {
    error((e as Error).message, CONFIG_FILE);
    return { problems, skipped };
  }

  try {
    const saved = await readSavedSchema(root);
    if (saved.pages?.length) assertSiteSchema(saved);
    else warn('Not analyzed: all content will be static', SCHEMA_FILE, 'Run: nextpress analyze');
  } catch (e) {
    error((e as Error).message, SCHEMA_FILE, 'Fix the file, or delete it and run nextpress analyze again');
  }

  const designDir = path.join(root, config.source.dir);
  const design = await listFiles(designDir).catch(() => [] as string[]);
  for (const file of design) {
    const shown = `${config.source.dir}/${file}`;
    if (PRIVATE_FILES.test(file)) {
      error('Looks private, and every design file is published with the plugin', shown, 'Move it out of the design folder');
    }
    if (!file.endsWith('.html')) continue;
    const html = await readFile(path.join(designDir, file), 'utf8');
    const names = [...html.matchAll(/\sdata-np\s*=\s*["']([^"']*)["']/g)].map((m) => m[1]!);
    for (const name of new Set(names.filter((n, i) => names.indexOf(n) !== i))) {
      error(`data-np="${name}" is used more than once`, shown, 'Give each element its own name');
    }
    if (/<(script|link)\b[^>]*\b(src|href)\s*=\s*["']http:\/\//i.test(html)) {
      warn('Loads a script or stylesheet over insecure http', shown, 'Use https');
    }
  }
  if (problems.some((p) => p.file === SCHEMA_FILE && p.level === 'error')) return { problems, skipped };

  try {
    const result = await build(root, { write: false, warn: (message) => warn(message) });
    const main = result.files.get(`${config.slug}.php`)?.toString() ?? '';
    if (!/^<\?php\n\/\*\*\n \* Plugin Name: \S/.test(main)) error('The plugin header is missing', `${config.slug}.php`);
    const lint = await phpLint(result.files);
    if (lint) problems.push(...lint);
    else skipped.push('PHP syntax (PHP is not installed)');
  } catch (e) {
    error((e as Error).message);
  }
  skipped.push('WordPress coding standards and compatibility across versions');
  return { problems, skipped };
}
