import { cp, mkdtemp, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validate } from '@nextpresswp/validator';

const example = fileURLToPath(new URL('../examples/landing', import.meta.url));
let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'nextpress-validate-'));
  await cp(path.join(example, 'design'), path.join(root, 'design'), { recursive: true });
  await cp(path.join(example, 'nextpress.config.json'), path.join(root, 'nextpress.config.json'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const errors = async () => (await validate(root)).problems.filter((p) => p.level === 'error').map((p) => `${p.file}: ${p.message}`);

describe('validate', () => {
  it('passes a good project without writing anything', async () => {
    const before = await readdir(root);
    expect(await errors()).toEqual([]);
    expect(await readdir(root)).toEqual(before);
  });

  it('finds private files, duplicate names and PHP', async () => {
    await writeFile(path.join(root, 'design', 'backup.sql'), '');
    await writeFile(path.join(root, 'design', 'two.html'), '<p data-np="a">x</p><p data-np="a">y</p>');
    await writeFile(path.join(root, 'design', 'x.php'), '<?php');
    const found = (await errors()).join('\n');
    expect(found).toMatch(/backup\.sql: Looks private/);
    expect(found).toMatch(/two\.html: data-np="a"/);
    expect(found).toMatch(/PHP files are not allowed/);
  });

  it('reports a broken schema or configuration', async () => {
    await mkdir(path.join(root, 'config'));
    await writeFile(path.join(root, 'config', 'content-schema.json'), '{ nope');
    expect((await errors()).join()).toMatch(/content-schema\.json/);
    await writeFile(path.join(root, 'nextpress.config.json'), '{}');
    expect((await errors()).join()).toMatch(/"name" is required/);
  });
});
