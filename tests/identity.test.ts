import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { build } from '@nextpresswp/generator';
import { readDesign } from '@nextpresswp/parser-html';
import type { SiteSchema } from '@nextpresswp/schema';

let root: string;
let design: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'nextpress-id-'));
  design = path.join(root, 'design');
  await mkdir(design);
  await writeFile(path.join(root, 'nextpress.config.json'), '{"name":"Mapping Test","slug":"mapping-test"}');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const hero = (extra = '') => `<section class="hero"><h1>Hero title</h1>${extra}<p>Hero intro</p></section>`;
const block = (title: string, text: string) => `<section><h2>${title}</h2><p>${text}</p></section>`;
const about = block('About us', 'About text');
const contact = block('Contact us', 'Contact text');
const card = (...lines: string[]) => `<article>${lines.map((l) => `<p>${l}</p>`).join('')}</article>`;
const list = (id: string, prefix: string) =>
  `<section id="${id}">${['A', 'B', 'C'].map((x) => card(`${prefix} ${x}`, `Name ${prefix} ${x}`)).join('')}</section>`;

const parse = async (body: string, saved?: SiteSchema) => {
  await writeFile(path.join(design, 'index.html'), `<body>${body}</body>`);
  return readDesign(design, saved);
};
/** Design text to the key its saved value lives under. */
const keys = (schema: SiteSchema) =>
  Object.fromEntries(schema.pages[0]!.sections.flatMap((s) => s.fields.map((f) => [f.value, f.key!])));

describe('stable keys', () => {
  it('survive reordered sections and inserted fields', async () => {
    const first = (await parse(hero() + about + contact)).schema;
    const second = (await parse(hero('<p>Brand new</p>') + contact + about, structuredClone(first))).schema;
    const [a, b] = [keys(first), keys(second)];
    for (const text of Object.keys(a)) expect(b[text], text).toBe(a[text]);
    expect(Object.values(a)).not.toContain(b['Brand new']);
  });

  it('follow an edit, and say so', async () => {
    const first = (await parse(about + contact)).schema;
    const result = await parse(about.replace('About text', 'Rewritten') + contact, structuredClone(first));
    expect(keys(result.schema)['Rewritten']).toBe(keys(first)['About text']);
    expect(result.warnings.join()).toMatch(/"Rewritten" treated as an edit of "About text"/);
  });

  it('are retired on delete, never reused, and restored on return', async () => {
    const first = (await parse(about + contact)).schema;
    const removed = keys(first)['About text'];
    const without = (await parse(contact, structuredClone(first))).schema;
    expect(Object.values(keys(without))).not.toContain(removed);
    expect(without.pages[0]!.retired!.fields.map((f) => f.key)).toContain(removed);

    const other = (await parse(contact + block('Pricing', 'Unrelated'), structuredClone(without))).schema;
    expect(Object.values(keys(other))).not.toContain(removed);

    const back = (await parse(about + contact, structuredClone(other))).schema;
    expect(keys(back)['About text']).toBe(removed);
  });

  it('do not guess between several rewritten fields', async () => {
    const first = (await parse('<section><p>One</p><p>Two</p></section>')).schema;
    const second = (await parse('<section><p>Xx</p><p>Yy</p></section>', structuredClone(first))).schema;
    for (const key of Object.values(keys(second))) expect(Object.values(keys(first))).not.toContain(key);
  });

  it('follow data-np through a complete rewrite and move', async () => {
    const first = (await parse('<section><p data-np="lead">Old</p><p>Two</p></section>' + contact)).schema;
    const second = (await parse(contact.replace('</section>', '<h3 data-np="lead">Entirely new</h3></section>'), structuredClone(first))).schema;
    expect(keys(second)['Entirely new']).toBe(keys(first)['Old']);
  });

  it('keep repeated blocks and their item fields apart', async () => {
    const first = (await parse(list('quotes', 'Quote') + list('team', 'Role'))).schema;
    const swapped = ['A', 'B', 'C'].map((x) => card(`Name Quote ${x}`, `Quote ${x}`)).join('');
    const second = (await parse(list('team', 'Role') + `<section id="quotes">${swapped}</section>`, structuredClone(first))).schema;
    const repeat = (s: SiteSchema, id: string) => s.pages[0]!.sections.find((x) => x.id === id)!.repeats[0]!;
    expect(repeat(second, 'quotes').key).toBe(repeat(first, 'quotes').key);
    expect(repeat(second, 'team').key).toBe(repeat(first, 'team').key);
    const byValue = (s: SiteSchema) => Object.fromEntries(repeat(s, 'quotes').fields.map((f) => [f.value, f.key]));
    expect(byValue(second)['Quote A']).toBe(byValue(first)['Quote A']);
    expect(byValue(second)['Name Quote A']).toBe(byValue(first)['Name Quote A']);
  });

  it('are shared by identical header fields on a page added later', async () => {
    const header = '<header><p>Brand</p></header>';
    const first = (await parse(header)).schema;
    await writeFile(path.join(design, 'about.html'), `<body>${header}</body>`);
    const second = (await readDesign(design, structuredClone(first))).schema;
    const found = second.pages.map((p) => p.sections[0]!.fields[0]!.key);
    expect(found[0]).toBe(found[1]);
  });
});

describe('upgrade and rebuild', () => {
  const save = async (schema: object) => {
    await mkdir(path.join(root, 'config'), { recursive: true });
    await writeFile(path.join(root, 'config', 'content-schema.json'), JSON.stringify(schema));
  };
  const saved = async () => readFile(path.join(root, 'config', 'content-schema.json'), 'utf8');

  it('keeps the storage names of a schema written before stable keys', async () => {
    // Written by the previous version for hero, about, contact and a quotes list.
    await save(JSON.parse(await readFile(fileURLToPath(new URL('./legacy-schema.json', import.meta.url)), 'utf8')));
    const quotes = `<section id="quotes">${['A', 'B', 'C'].map((x) => card(`Name ${x}`, `Quote ${x}`)).join('')}</section>`;
    await parse(hero('<p>Brand new</p>') + contact + about + quotes);
    const result = await build(root);
    const data = JSON.parse(await readFile(path.join(result.pluginDir, 'data', 'content.json'), 'utf8'));
    const stores = Object.fromEntries(Object.values<any>(data.pages.index).map((f) => [f.default, f.store]));
    expect(stores['Hero intro']).toBe('hero__p-1');
    expect(stores['About text']).toBe('section__p-1');
    expect(stores['Contact text']).toBe('section-2__p-1');
    expect(stores['Brand new']).toMatch(/^f_/);
    const repeat = data.repeats['index.quotes.1'];
    expect(repeat.fields['p-1'].default).toBe('Quote A');
    expect(repeat.fields['p-2'].default).toBe('Name A');
  });

  it('settles: building twice changes nothing', async () => {
    await save((await parse(hero() + about + list('quotes', 'Quote'))).schema);
    await parse(about + hero('<p>More</p>') + list('quotes', 'Quote'));
    await build(root);
    const first = await saved();
    await build(root);
    expect(await saved()).toBe(first);
  });

  it('keeps a section added after analyze static across builds', async () => {
    await save((await parse(about)).schema);
    await parse(about + contact);
    expect((await build(root)).editable).toBe(2);
    expect((await build(root)).editable).toBe(2);
  });
});

describe('unrelated content', () => {
  it('never inherits the key of a section it merely replaces', async () => {
    const first = (await parse(about + contact)).schema;
    const second = (await parse(block('Pricing', 'Unrelated') + contact, structuredClone(first))).schema;
    const old = Object.values(keys(first));
    expect(old).not.toContain(keys(second)['Pricing']);
    expect(old).not.toContain(keys(second)['Unrelated']);
    expect(keys(second)['Contact text']).toBe(keys(first)['Contact text']);
  });
});
