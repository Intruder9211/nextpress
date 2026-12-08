import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeDesign } from '@nextpresswp/parser-html';
import { assertSiteSchema, mergeReviews } from '@nextpresswp/schema';

const example = fileURLToPath(new URL('../examples/landing/design', import.meta.url));
let design: string;
beforeEach(async () => {
  design = await mkdtemp(path.join(tmpdir(), 'nextpress-design-'));
  await cp(example, design, { recursive: true });
});
afterEach(() => rm(design, { recursive: true, force: true }));

describe('analyzeDesign', () => {
  it('detects sections, fields, repeats and styles', async () => {
    const schema = await analyzeDesign(design);
    const sections = schema.pages[0]!.sections;
    expect(sections.map((s) => [s.type, s.id])).toEqual([
      ['header', 'site-header'],
      ['hero', 'hero'],
      ['section', 'services'],
      ['section', 'contact'],
      ['footer', 'footer'],
    ]);
    expect(sections[0]!.contains).toEqual(['navigation']);
    expect(sections[1]!.fields.map((f) => f.value)).toEqual(['Design that ships', 'We build fast websites.', 'Start a project']);
    expect(sections[2]!.repeats[0]).toMatchObject({ count: 3, selector: 'div.grid > article.card' });
    expect(sections[2]!.fields.map((f) => f.value)).toEqual(['Services']);
    expect(sections[3]!.contains).toEqual(['form']);
    expect(schema.styles.colors).toContain('#0e1116');
    expect(schema.styles.breakpoints).toEqual(['(max-width: 700px)']);
    expect(schema.issues).toEqual([]);
  });

  it('reports missing references and broken CSS without failing', async () => {
    await writeFile(path.join(design, 'css', 'bad.css'), 'a { color: red');
    await writeFile(path.join(design, 'css', 'ref.css'), 'a { background: url("../assets/none.png") }');
    await writeFile(path.join(design, 'extra.html'), '<img src="gone.jpg" srcset="gone@2x.jpg 2x">');
    const messages = (await analyzeDesign(design)).issues.map((i) => `${i.file}: ${i.message}`).join('\n');
    expect(messages).toMatch(/bad\.css: CSS could not be parsed/);
    expect(messages).toMatch(/ref\.css: .*none\.png/);
    expect(messages).toMatch(/extra\.html: .*gone\.jpg/);
    expect(messages).toMatch(/gone@2x\.jpg/);
  });
});

describe('schema', () => {
  it('keeps developer corrections and reports lost ones', async () => {
    const first = await analyzeDesign(design);
    const edited = structuredClone(first);
    Object.assign(edited.pages[0]!.sections[2]!, { type: 'hero', label: 'Mine', reviewed: true });
    edited.pages[0]!.sections.push({ ...edited.pages[0]!.sections[0]!, id: 'removed', reviewed: true });
    const { schema, lost } = mergeReviews(first, edited);
    expect(schema.pages[0]!.sections[2]).toMatchObject({ type: 'hero', label: 'Mine', reviewed: true });
    expect(lost).toEqual(['index / removed']);
  });

  it('rejects data that does not match', async () => {
    const schema = await analyzeDesign(design);
    expect(() => assertSiteSchema({ ...schema, php: '<?php' })).toThrow(/Invalid NEXTPRESS schema/);
  });
});
