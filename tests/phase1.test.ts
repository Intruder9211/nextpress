import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, setConfigValue } from '@nextpresswp/core';
import { build } from '@nextpresswp/generator';

const bin = (p: string) => fileURLToPath(new URL(`../packages/${p}`, import.meta.url));
const create = bin('create-nextpress/dist/index.js');
const cli = bin('cli/bin/nextpress.js');

let dir: string;
let root: string;
const node = (args: string[], cwd: string) => execFileSync(process.execPath, args, { cwd, stdio: 'pipe' }).toString();

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'nextpress-'));
  root = path.join(dir, 'my-website');
  node([create, 'my-website', '--yes', '--no-install'], dir);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('create-nextpress', () => {
  it('creates the project structure and scripts', async () => {
    const entries = ['design/index.html', 'design/css', 'design/js', 'design/assets', 'figma', 'config/content-schema.json', 'nextpress.config.json'];
    for (const entry of entries) await expect(stat(path.join(root, entry))).resolves.toBeTruthy();
    const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    expect(manifest.scripts).toEqual({ 'wp:dev': 'nextpress dev', 'wp:build': 'nextpress build', 'wp:validate': 'nextpress validate' });
  });

  it('refuses a non-empty folder and a bad name', () => {
    expect(() => node([create, 'my-website', '--yes', '--no-install'], dir)).toThrow(/not empty/);
    expect(() => node([create, 'Bad Name', '--yes', '--no-install'], dir)).toThrow(/not a valid/);
  });
});

describe('cli', () => {
  it('reports version, help, config and doctor', () => {
    expect(node([cli, '--version'], root).trim()).toBe('0.1.2');
    expect(node([cli, '--help'], root)).toMatch(/build[\s\S]*dev[\s\S]*config[\s\S]*doctor/);
    expect(JSON.parse(node([cli, 'config'], root)).slug).toBe('my-website');
    expect(node([cli, 'doctor'], root)).toMatch(/Project: my-website/);
  });

  it('exits non-zero outside a project', () => {
    expect(() => node([cli, 'build'], dir)).toThrow(/not found/);
  });
});

describe('config', () => {
  it('updates valid values and never writes invalid ones', async () => {
    await setConfigValue(root, 'version', '2.0.0');
    await expect(setConfigValue(root, 'version', 'abc')).rejects.toThrow(/version/);
    await expect(setConfigValue(root, 'slug', 'x')).rejects.toThrow(/cannot be set/);
    expect((await loadConfig(root)).version).toBe('2.0.0');
  });

  it('rejects escaping paths, unsafe slugs and header injection', async () => {
    const write = (data: object) => writeFile(path.join(root, 'nextpress.config.json'), JSON.stringify(data));
    await write({ name: 'x', source: { dir: '../..' } });
    await expect(loadConfig(root)).rejects.toThrow(/source.dir/);
    await write({ name: 'x', slug: '../x' });
    await expect(loadConfig(root)).rejects.toThrow(/slug/);
    await write({ name: 'Evil */ x(); /*\n?>', slug: 'x' });
    expect((await loadConfig(root)).name).not.toMatch(/\*\/|\?>|\n/);
  });
});

describe('build', () => {
  it('produces a reproducible ZIP with rewritten references', async () => {
    const warnings: string[] = [];
    const result = await build(root, { warn: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
    expect(path.relative(root, result.zipPath)).toBe(path.join('dist', 'my-website.zip'));
    const zip = await readFile(result.zipPath);
    expect(zip.includes('my-website/my-website.php')).toBe(true);
    expect(zip.includes('.nextpress-generated')).toBe(false);
    const read = (f: string) => readFile(path.join(result.pluginDir, f), 'utf8');
    expect(await read('my-website.php')).toContain("'url' => 'css/style.css'");
    expect(await read('templates/index.body.html')).toContain('{{nextpress:page:about}}');
    expect((await readFile((await build(root)).zipPath)).equals(zip)).toBe(true);
  });

  it('rejects PHP in the design folder', async () => {
    await writeFile(path.join(root, 'design', 'shell.php'), '<?php');
    await expect(build(root)).rejects.toThrow(/PHP files are not allowed/);
  });

  it('does not delete files it did not generate', async () => {
    const mine = path.join(root, 'src', 'generated-plugin', 'mine.txt');
    await mkdir(path.dirname(mine), { recursive: true });
    await writeFile(mine, 'keep');
    await expect(build(root)).rejects.toThrow(/did not create/);
    expect(await readFile(mine, 'utf8')).toBe('keep');
  });
});
