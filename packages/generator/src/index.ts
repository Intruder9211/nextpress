import { createHash } from 'node:crypto';
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SLUG_PATTERN, listFiles, writeSchema, loadConfig, readSavedSchema, type NextpressConfig } from '@nextpresswp/core';
import { createZip } from '@nextpresswp/packager';
import { readDesign } from '@nextpresswp/parser-html';
import { buildContent } from './content.js';
import { canvasFile, pluginFile } from './php.js';
import { runtimeFile } from './runtime.js';

export const PLUGIN_DIR = 'src/generated-plugin';
/** Proves a folder is ours before we empty it. Never packaged. */
const MARKER = '.nextpress-generated';

export interface BuildResult {
  config: NextpressConfig;
  pluginDir: string;
  zipPath: string;
  pages: string[];
  assets: number;
  editable: number;
  dynamic: number;
  bytes: number;
  /** The generated plugin, by path inside the plugin folder. */
  files: Map<string, Buffer>;
}

async function emptyManagedDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const entries = await readdir(dir);
  if (entries.length && !(await access(path.join(dir, MARKER)).then(() => true, () => false))) {
    throw new Error(`${PLUGIN_DIR} has files NEXTPRESS did not create. Move them elsewhere, then build again.`);
  }
  // Keep the folder itself so a running preview keeps its mount.
  for (const entry of entries) await rm(path.join(dir, entry), { recursive: true, force: true });
  await writeFile(path.join(dir, MARKER), 'Managed by NEXTPRESS. Changes here are overwritten.\n');
}

export interface BuildOptions {
  warn?: (message: string) => void;
  /** false generates in memory and changes nothing on disk. */
  write?: boolean;
}

export async function build(root: string, { warn = () => {}, write = true }: BuildOptions = {}): Promise<BuildResult> {
  const config = await loadConfig(root);
  const dirName = config.source.dir;
  const designDir = path.join(root, dirName);

  const all = await listFiles(designDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`Design folder "${dirName}" does not exist`);
  });
  const php = all.find((f) => /\.(php\d?|phps|pht|phtml|phar)$/i.test(f));
  if (php) throw new Error(`PHP files are not allowed in the design folder: ${php}`);

  const names = all.filter((f) => /^[^/]+\.html$/.test(f)).map((f) => f.slice(0, -'.html'.length));
  if (!names.length) throw new Error(`No .html files found in ${dirName}/`);
  const invalid = names.find((n) => !SLUG_PATTERN.test(n));
  if (invalid) throw new Error(`Rename ${dirName}/${invalid}.html: use lowercase letters, numbers and hyphens`);
  if (config.frontPage && !names.includes(config.frontPage)) {
    throw new Error(`"frontPage" is "${config.frontPage}" but ${dirName}/${config.frontPage}.html does not exist`);
  }
  for (const nested of all.filter((f) => f.includes('/') && f.endsWith('.html'))) {
    warn(`${nested}: only top-level .html files become pages`);
  }

  const saved = await readSavedSchema(root);
  const { schema, documents, warnings } = await readDesign(designDir, saved);
  for (const issue of schema.issues) warn(`${issue.file}: ${issue.message}`);
  warnings.forEach(warn);

  const assetFiles = schema.assets.map((asset) => asset.path);
  const files = new Map<string, Buffer>();
  for (const file of assetFiles) files.set(`assets/${file}`, await readFile(path.join(designDir, file)));

  const pages = documents.map((doc) => ({ ...doc, title: schema.pages.find((p) => p.name === doc.name)!.title }));
  for (const page of pages) {
    files.set(`templates/${page.name}.head.html`, Buffer.from(page.head));
    files.set(`templates/${page.name}.body.html`, Buffer.from(page.body));
    page.styles.forEach((style, i) => {
      // Relative to templates/, so the placeholder is resolved when PHP reads it.
      if ('inline' in style) files.set(`templates/${page.name}.${i}.css`, Buffer.from(style.inline));
    });
  }

  // Content hashes bust browser caches when a file changes.
  const version = (ref: { url: string; local: boolean }) => {
    if (!ref.local) return '';
    const data = files.get(`assets/${decodeURIComponent(ref.url.split(/[?#]/)[0]!)}`);
    return data ? createHash('sha1').update(data).digest('hex').slice(0, 8) : '';
  };
  files.set(`${config.slug}.php`, Buffer.from(pluginFile(config, pages, version)));
  const content = buildContent(config.name, config.slug, documents);
  files.set('data/content.json', Buffer.from(JSON.stringify(content)));
  files.set('includes/content.php', Buffer.from(runtimeFile(`nextpress_${config.slug.replace(/-/g, '_')}`)));
  files.set('canvas.php', Buffer.from(canvasFile(config)));

  const pluginDir = path.join(root, PLUGIN_DIR);
  const zipPath = path.join(root, 'dist', `${config.slug}.zip`);
  const summary = {
    config,
    pluginDir,
    zipPath,
    pages: names,
    assets: assetFiles.length,
    editable: documents.reduce((n, d) => n + d.fields.length, 0),
    dynamic: Object.keys(content.repeats).length,
    files,
  };
  if (!write) return { ...summary, bytes: 0 };
  await emptyManagedDir(pluginDir);
  for (const [file, data] of files) {
    const target = path.join(pluginDir, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data);
  }

  // Remember the keys this build used, so the next one can recognise the same content.
  // Only after the plugin was written, and only for projects that have been analyzed.
  if (saved.pages?.length) await writeSchema(root, schema);

  const zip = createZip([...files].map(([file, data]) => ({ name: `${config.slug}/${file}`, data })));
  await mkdir(path.dirname(zipPath), { recursive: true });
  await writeFile(zipPath, zip);

  return { ...summary, bytes: zip.length };
}
