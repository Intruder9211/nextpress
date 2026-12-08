import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { build } from '@nextpresswp/generator';
import { analyzeDesign, readDesign } from '@nextpresswp/parser-html';
import { assertSiteSchema, mergeReviews } from '@nextpresswp/schema';

const example = fileURLToPath(new URL('../examples/landing', import.meta.url));
let root: string;
let design: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'nextpress-content-'));
  design = path.join(root, 'design');
  await cp(path.join(example, 'design'), design, { recursive: true });
  await cp(path.join(example, 'nextpress.config.json'), path.join(root, 'nextpress.config.json'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const save = async (schema: object) => {
  await mkdir(path.join(root, 'config'), { recursive: true });
  await writeFile(path.join(root, 'config', 'content-schema.json'), JSON.stringify(schema));
};

describe('classification', () => {
  it('recommends modes', async () => {
    const [header, hero, services] = (await analyzeDesign(design)).pages[0]!.sections;
    expect([header!.mode, hero!.mode]).toEqual(['editable', 'editable']);
    expect(services!.repeats[0]!.mode).toBe('dynamic');
  });

  it('keeps decisions across analyses, even hand edits', async () => {
    const first = await analyzeDesign(design);
    const edited = structuredClone(first);
    const sections = edited.pages[0]!.sections;
    sections[1]!.mode = 'static';
    sections[2]!.repeats[0]!.mode = 'static';
    sections[0]!.fields[0]!.mode = 'static';
    const { schema } = mergeReviews(first, edited);
    assertSiteSchema(schema);
    expect(schema.pages[0]!.sections[1]!.mode).toBe('static');
    expect(schema.pages[0]!.sections[2]!.repeats[0]!.mode).toBe('static');
    expect(schema.pages[0]!.sections[0]!.fields[0]!.mode).toBe('static');
  });
});

describe('content binding', () => {
  it('leaves everything static in a project that was never analyzed', async () => {
    const result = await build(root);
    expect([result.editable, result.dynamic]).toEqual([0, 0]);
  });

  it('binds fields and repeating blocks', async () => {
    const saved = await analyzeDesign(design);
    const [doc] = (await readDesign(design, saved)).documents;
    const section = (id: string) => saved.pages[0]!.sections.find((s) => s.id === id)!;
    expect(doc!.body).toContain(`<h1>{{nextpress:field:${section('hero').fields[0]!.key}}}</h1>`);
    expect(doc!.body).toContain(`href="{{nextpress:field:${section('site-header').fields[1]!.key}.href}}"`);
    const records = section('services').repeats[0]!;
    expect(doc!.body.split(`{{nextpress:repeat:${records.key}}}`)).toHaveLength(2);
    expect(doc!.body).not.toContain('Care plans');
    // Inline markup is kept as editable HTML.
    expect(doc!.fields.find((f) => f.key === section('hero').fields[1]!.key)).toMatchObject({ kind: 'html', value: 'We build <em>fast</em> websites.', global: false });
    const repeat = doc!.repeats[0]!;
    const [title, text] = records.fields.map((f) => `{{nextpress:item:${f.key}}}`);
    expect(repeat.template).toBe(`<article class="card"><h3>${title}</h3><p>${text}</p></article>`);
    expect(repeat.items.map((i) => i.title)).toEqual(['Design', 'Build', 'Support']);
  });

  it('honours static decisions', async () => {
    const saved = await analyzeDesign(design);
    for (const section of saved.pages[0]!.sections) {
      section.mode = 'static';
      section.repeats.forEach((r) => (r.mode = 'static'));
    }
    await save(saved);
    const result = await build(root);
    expect([result.editable, result.dynamic]).toEqual([0, 0]);
  });

  it('never writes design text into PHP', async () => {
    await writeFile(path.join(design, 'index.html'), '<body><section class="hero"><h1>UNIQUE-MARKER</h1></section></body>');
    await save(await analyzeDesign(design));
    const result = await build(root);
    const read = (f: string) => readFile(path.join(result.pluginDir, f), 'utf8');
    expect(await read('includes/content.php')).not.toContain('UNIQUE-MARKER');
    expect(await read('landing-example.php')).not.toContain('UNIQUE-MARKER');
    expect(await read('data/content.json')).toContain('UNIQUE-MARKER');
  });

  it('keeps text static when WordPress would strip its markup', async () => {
    await writeFile(path.join(design, 'index.html'), '<body><section><p><label>x <input></label></p></section></body>');
    const { documents } = await readDesign(design, await analyzeDesign(design));
    expect(documents[0]!.body).toContain('<input>');
  });
});
