import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { CONFIG_FILE, ui } from '@nextpresswp/core';
import { build } from '@nextpresswp/generator';
import { helperPlugin } from './helper.js';

const PLAYGROUND = '@wp-playground/cli@3';

export interface DevOptions {
  port?: number;
  /** Throw away the preview's database and uploads first. */
  reset?: boolean;
}

const portIsFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => probe.close(() => resolve(true)))
      .listen(port);
  });

/** Stops the child and everything it started (npx starts further processes). */
export function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
  else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
}

/** Builds, runs WordPress Playground with the plugin mounted, and rebuilds on change. */
export async function dev(root: string, { port = 9400, reset = false }: DevOptions = {}): Promise<void> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be between 1 and 65535');
  if (!(await portIsFree(port))) {
    throw new Error(`Port ${port} is in use. Stop the other preview, or pass --port <number>.`);
  }

  const preview = path.join(root, 'preview');
  const [database, uploads, helpers] = ['database', 'uploads', 'mu-plugins'].map((d) => path.join(preview, d)) as [string, string, string];
  if (reset) {
    for (const dir of [database, uploads]) await rm(dir, { recursive: true, force: true });
    ui.done('Preview content reset');
  }
  for (const dir of [database, uploads, helpers]) await mkdir(dir, { recursive: true });

  const warn = (message: string) => ui.warn(message);
  const { config, pluginDir } = await build(root, { warn });
  ui.done('Plugin built');

  // Tells the preview that there is a new build to pick up.
  const stamp = () => writeFile(path.join(helpers, 'build.txt'), String(Date.now()));
  await stamp();
  await writeFile(path.join(helpers, 'nextpress-preview.php'), helperPlugin(config.slug));

  const blueprint = path.join(preview, 'blueprint.json');
  const steps = [
    { step: 'runPHP', code: "<?php require '/wordpress/wp-load.php'; update_option('permalink_structure', '/%postname%/'); flush_rewrite_rules();" },
    { step: 'activatePlugin', pluginPath: `${config.slug}/${config.slug}.php` },
  ];
  await writeFile(blueprint, JSON.stringify({ login: true, steps }, null, 2));

  let timer: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();
  const rebuild = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      queue = queue.then(async () => {
        try {
          await build(root, { warn });
          await stamp();
          ui.done('Rebuilt');
        } catch (error) {
          ui.fail((error as Error).message);
        }
      });
    }, 200);
  };
  const watchers = [
    watch(path.join(root, config.source.dir), { recursive: true }, rebuild),
    watch(root, (_, file) => {
      if (file === CONFIG_FILE) rebuild();
    }),
  ];
  const decisions = path.join(root, 'config');
  if (existsSync(decisions)) watchers.push(watch(decisions, rebuild));

  ui.step(`Starting WordPress Playground on port ${port} (the first run downloads it)`);
  ui.hint('Admin edits are kept in preview/. Start over with --reset.');
  ui.hint('Restart after changing the plugin slug.');

  const mount = (flag: string, from: string, to: string) => [flag, from, `/wordpress/wp-content/${to}`];
  const args = [
    '--yes',
    PLAYGROUND,
    'server',
    `--port=${port}`,
    ...mount('--mount-dir-before-install', database, 'database'),
    ...mount('--mount-dir', uploads, 'uploads'),
    ...mount('--mount-dir', helpers, 'mu-plugins'),
    ...mount('--mount-dir', pluginDir, `plugins/${config.slug}`),
    `--blueprint=${blueprint}`,
  ];
  // npx is a .cmd file on Windows, which needs a shell and one quoted command line.
  // Elsewhere a separate process group lets us stop all of it at once.
  const child =
    process.platform === 'win32'
      ? spawn(['npx', ...args.map((a) => `"${a}"`)].join(' '), { stdio: 'inherit', shell: true })
      : spawn('npx', args, { stdio: 'inherit', detached: true });

  let stopping = false;
  const stop = () => {
    stopping = true;
    killTree(child);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  signals.forEach((s) => process.on(s, stop));
  process.on('exit', stop);

  try {
    await new Promise<void>((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', (code) =>
        code && !stopping ? reject(new Error(`WordPress Playground exited with code ${code}`)) : resolve(),
      );
    });
  } finally {
    signals.forEach((s) => process.off(s, stop));
    process.off('exit', stop);
    watchers.forEach((w) => w.close());
  }
}
