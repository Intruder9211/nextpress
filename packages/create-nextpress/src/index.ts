#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { confirm, input } from '@inquirer/prompts';
import { createProject, runDoctor, ui } from '@nextpresswp/core';
import { Command } from 'commander';

const VERSION = '0.1.0';

/** Inside the NEXTPRESS repository, link the local CLI instead of the registry. */
function cliDependency(root: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const local = path.resolve(here, '..', '..', 'cli');
  const inRepo = path.basename(path.dirname(local)) === 'packages' && existsSync(path.join(local, 'package.json'));
  return inRepo ? `file:${path.relative(root, local).replace(/\\/g, '/')}` : `^${VERSION}`;
}

const titleCase = (slug: string) =>
  slug.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');

async function run(directory: string | undefined, options: { yes?: boolean; name?: string; install: boolean }) {
  ui.banner('create');
  for (const check of runDoctor()) {
    if (check.status === 'fail') throw new Error(`${check.name}: ${check.detail}`);
    if (check.status === 'ok') ui.done(`${check.name}: ${check.detail}`);
    else ui.warn(`${check.name}: ${check.detail}`);
  }
  console.log();

  const ask = Boolean(process.stdin.isTTY) && !options.yes;
  const target = directory ?? (ask ? await input({ message: 'Project folder', default: 'my-website' }) : undefined);
  if (!target) throw new Error('Usage: npx create-nextpress <project-folder>');

  const root = path.resolve(target);
  const fallback = titleCase(path.basename(root));
  const name = options.name ?? (ask ? await input({ message: 'Plugin name', default: fallback }) : fallback);
  const install = options.install && (ask ? await confirm({ message: 'Install dependencies now?', default: true }) : true);

  await createProject({ root, name, cliDependency: cliDependency(root) });
  ui.done(`Created ${path.basename(root)} (design source: HTML/CSS/JS)`);

  if (install) {
    ui.step('Installing dependencies');
    const result = spawnSync('npm install', { cwd: root, stdio: 'inherit', shell: true });
    if (result.status !== 0) throw new Error(`npm install failed. Fix the error above, then run it again in ${root}`);
    ui.done('Dependencies installed');
  }

  console.log('\n  Next:\n');
  console.log(`    cd ${target}`);
  if (!install) console.log('    npm install');
  console.log('    npm run wp:dev\n    npm run wp:build\n');
}

try {
  await new Command()
    .name('create-nextpress')
    .description('Create a new NEXTPRESS project.')
    .version(VERSION, '-v, --version')
    .argument('[folder]', 'project folder')
    .option('-n, --name <name>', 'plugin name')
    .option('-y, --yes', 'accept defaults, ask nothing')
    .option('--no-install', 'skip npm install')
    .action(run)
    .parseAsync();
} catch (error) {
  ui.fail((error as Error).message);
  process.exitCode = 1;
}
