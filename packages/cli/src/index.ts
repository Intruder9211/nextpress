import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, runDoctor, setConfigValue, ui } from '@nextpresswp/core';
import { build } from '@nextpresswp/generator';
import { dev } from '@nextpresswp/preview';
import { validate } from '@nextpresswp/validator';
import { Command } from 'commander';
import { analyze } from './analyze.js';
import { registerFigma } from './figma.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const root = process.cwd();
const program = new Command()
  .name('nextpress')
  .description('NEXTPRESS: turn HTML/CSS designs into installable WordPress plugins.')
  .version(version, '-v, --version');

program
  .command('analyze')
  .description('detect pages, sections and assets and save config/content-schema.json')
  .option('-r, --review', 'correct detected sections interactively')
  .option('--figma <url-or-key>', 'analyze a Figma file instead of local HTML')
  .option('--ai', 'refine unreviewed sections using your own AI API key (OPENAI_API_KEY)')
  .action(async (options: { review?: boolean; figma?: string; ai?: boolean }) => {
    ui.banner('analyze');
    await analyze(root, options);
  });

program
  .command('validate')
  .description('check configuration, design, schema and generated plugin without changing anything')
  .action(async () => {
    ui.banner('validate');
    const { problems, skipped } = await validate(root);
    for (const p of problems) {
      (p.level === 'error' ? ui.fail : ui.warn)(p.file ? `${p.file}: ${p.message}` : p.message);
      if (p.fix) ui.hint(p.fix);
    }
    skipped.forEach((s) => ui.warn(`Not checked: ${s}`));
    const errors = problems.filter((p) => p.level === 'error').length;
    if (errors) {
      ui.fail(`${errors} error(s)`);
      process.exitCode = 1;
    } else ui.done(`No errors, ${problems.length} warning(s)`);
  });

program
  .command('build')
  .description('generate the plugin and package dist/<slug>.zip')
  .action(async () => {
    ui.banner('build');
    const result = await build(root, { warn: ui.warn });
    ui.done(`${result.pages.length} page(s), ${result.assets} asset(s)`);
    ui.done(`${result.editable} editable value(s), ${result.dynamic} dynamic block(s)`);
    ui.done(`${path.relative(root, result.zipPath).replace(/\\/g, '/')} (${(result.bytes / 1024).toFixed(1)} kB)`);
    ui.hint('Install in WordPress: Plugins > Add Plugin > Upload Plugin');
  });

program
  .command('dev')
  .description('preview in WordPress Playground, rebuilding on change')
  .option('-p, --port <number>', 'preview port', '9400')
  .option('--reset', 'discard the preview database and uploads')
  .action(async (options: { port: string; reset?: boolean }) => {
    ui.banner('dev');
    await dev(root, { port: Number(options.port), reset: options.reset });
  });

const config = program
  .command('config')
  .description('show or change the project configuration')
  .action(async () => console.log(JSON.stringify(await loadConfig(root), null, 2)));

config
  .command('set <key> <value>')
  .description('change name, version, description, author or frontPage')
  .action(async (key: string, value: string) => {
    await setConfigValue(root, key, value);
    ui.done(`${key} updated`);
  });

program
  .command('doctor')
  .description('check that this machine and project are ready')
  .action(async () => {
    ui.banner('doctor');
    for (const check of runDoctor()) {
      const text = `${check.name}: ${check.detail}`;
      if (check.status === 'ok') ui.done(text);
      else if (check.status === 'warn') ui.warn(text);
      else {
        ui.fail(text);
        process.exitCode = 1;
      }
    }
    try {
      const { slug } = await loadConfig(root);
      ui.done(`Project: ${slug}`);
    } catch (error) {
      ui.warn((error as Error).message);
    }
  });

registerFigma(program);

try {
  await program.parseAsync();
} catch (error) {
  ui.fail((error as Error).message);
  process.exitCode = 1;
}
