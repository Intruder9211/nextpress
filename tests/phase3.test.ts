import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { build } from '@nextpresswp/generator';
import { readDesign } from '@nextpresswp/parser-html';

const example = fileURLToPath(new URL('../examples/landing', import.meta.url));
let root: string;
let design: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'nextpress-gen-'));
  design = path.join(root, 'design');
  await cp(path.join(example, 'design'), design, { recursive: true });
  await cp(path.join(example, 'nextpress.config.json'), path.join(root, 'nextpress.config.json'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const page = (html: string) => writeFile(path.join(design, 'index.html'), html);

describe('page documents', () => {
  it('rewrites srcset, inline CSS urls and attributes', async () => {
    await page(`<html class="dark"><head><style>.a{background:url('assets/logo.svg')}</style></head>
      <body data-x="1" onload="x()"><img srcset="assets/logo.svg 1x, assets/logo.svg 2x"><div style="background:url(assets/logo.svg)"></div></body></html>`);
    const [doc] = (await readDesign(design)).documents;
    const asset = '{{nextpress:assets}}/assets/logo.svg';
    expect(doc!.body).toContain(`srcset="${asset} 1x, ${asset} 2x"`);
    expect(doc!.body).toContain(`url(${asset})`);
    expect(doc!.styles).toEqual([{ inline: `.a{background:url('${asset}')}`, media: 'all' }]);
    expect(doc!.htmlClass).toBe('dark');
    expect(doc!.bodyAttributes).toEqual({ 'data-x': '1' });
  });

  it('enqueues plain scripts and styles in order', async () => {
    await writeFile(path.join(design, 'a.js'), '');
    await page('<head><link rel="stylesheet" href="https://fonts.example/a?f=1"><link rel="stylesheet" href="css/style.css"></head><body><p>x</p><script src="a.js"></script></body>');
    const { documents, warnings } = await readDesign(design);
    expect(documents[0]!.styles.map((s) => 'url' in s && s.url)).toEqual(['https://fonts.example/a?f=1', 'css/style.css']);
    expect(documents[0]!.scripts).toEqual([{ url: 'a.js', local: true, footer: true }]);
    expect(documents[0]!.body).toBe('<p>x</p>');
    expect(warnings).toEqual([]);
  });

  it('leaves order-sensitive scripts in place and says so', async () => {
    await writeFile(path.join(design, 'a.js'), '');
    await page('<body><script src="a.js"></script><script>go()</script></body>');
    const { documents, warnings } = await readDesign(design);
    expect(documents[0]!.scripts).toEqual([]);
    expect(documents[0]!.body).toBe('<script src="{{nextpress:assets}}/a.js"></script><script>go()</script>');
    expect(warnings.join()).toMatch(/scripts stay/);
  });
});

describe('generated plugin', () => {
  it('has hooks, and design strings cannot break out of PHP', async () => {
    await page("<head><title>'); system('x'); //\\</title><link rel='stylesheet' href='css/style.css' media=\"'); evil(); \\\"></head><body></body>");
    const result = await build(root);
    const php = await readFile(path.join(result.pluginDir, 'landing-example.php'), 'utf8');
    expect(php).toContain('register_deactivation_hook');
    expect(php).toContain("add_action( 'wp_enqueue_scripts'");
    // Every quote from the design must arrive escaped.
    expect(php).not.toMatch(/(?<!\\)'\); (system|evil)/);
  });
});
