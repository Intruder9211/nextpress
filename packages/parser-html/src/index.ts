import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { listFiles } from '@nextpresswp/core';
import { SCHEMA_VERSION, assertSiteSchema, mergeReviews, type Design, type PageDocument, type Section, type SiteSchema } from '@nextpresswp/schema';
import postcss from 'postcss';
import { buildDocument } from './document.js';
import { parseHtmlPage, type SectionTargets } from './page.js';
import { isSpaShell, prerenderHtmlFile } from './prerender.js';

const KINDS: [SiteSchema['assets'][number]['kind'], RegExp][] = [
  ['style', /\.css$/i],
  ['script', /\.m?js$/i],
  ['image', /\.(png|jpe?g|gif|webp|avif|svg|ico)$/i],
  ['font', /\.(woff2?|ttf|otf|eot)$/i],
];
const EXTERNAL = /^([a-z][a-z0-9+.-]*:|\/\/|#|\?)/i;

/** Resolves a relative URL against the referring file; null for external URLs. */
function localTarget(from: string, url: string): string | null {
  if (!url || EXTERNAL.test(url)) return null;
  let target = url.split(/[?#]/)[0]!;
  try {
    target = decodeURIComponent(target);
  } catch {
    // keep a literal "%"
  }
  return target.startsWith('/') ? target : path.posix.normalize(path.posix.join(path.posix.dirname(from), target));
}

export async function analyzeDesign(designDir: string, saved?: Partial<SiteSchema>): Promise<SiteSchema> {
  return (await readDesign(designDir, saved)).schema;
}

/** Reads the design folder as data only: nothing in it is executed. */
export async function readDesign(designDir: string, saved?: Partial<SiteSchema>): Promise<Design> {
  const files = await listFiles(designDir);
  const known = new Set(files);
  const htmlFiles = files.filter((f) => /^[^/]+\.html$/.test(f));
  if (!htmlFiles.length) throw new Error(`No .html files found in ${designDir}`);

  const issues: SiteSchema['issues'] = [];
  const colors = new Set<string>();
  const fonts = new Set<string>();
  const breakpoints = new Set<string>();

  const check = (from: string, url: string) => {
    const target = localTarget(from, url);
    if (target !== null && !known.has(target)) issues.push({ file: from, message: `Missing file or unsupported path: ${url}` });
  };

  const readCss = (file: string, css: string) => {
    let root;
    try {
      root = postcss.parse(css);
    } catch (error) {
      issues.push({ file, message: `CSS could not be parsed: ${(error as { reason?: string }).reason ?? 'syntax error'}` });
      return;
    }
    root.walkAtRules('media', (rule) => void breakpoints.add(rule.params.trim()));
    root.walkDecls((decl) => {
      for (const match of decl.value.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)) check(file, match[2]!);
      if (decl.prop === 'font-family') fonts.add(decl.value.split(',')[0]!.replace(/['"]/g, '').trim());
      const noUrls = decl.value.replace(/url\([^)]*\)/g, '');
      for (const match of noUrls.matchAll(/#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|(?:rgb|hsl)a?\([^)]*\)/gi)) {
        colors.add(match[0].toLowerCase());
      }
    });
  };

  const pages: SiteSchema['pages'] = [];
  const sources: { name: string; html: string; targets: Map<Section, SectionTargets> }[] = [];
  const warnings: string[] = [];
  const context = {
    pageNames: new Set(htmlFiles.map((f) => f.slice(0, -5))),
    assets: new Set(files.filter((f) => !f.endsWith('.html'))),
    warn: (message: string) => void warnings.push(message),
  };
  for (const file of htmlFiles) {
    const name = file.slice(0, -5);
    const fullPath = path.join(designDir, file);
    let html = (await readFile(fullPath, 'utf8')).replace(/^\uFEFF/, '');
    if (isSpaShell(html)) {
      const rendered = await prerenderHtmlFile(fullPath);
      if (rendered) {
        html = rendered;
        warnings.push(`Pre-rendered JS-bundled page: ${file}`);
      }
    }
    const parsed = parseHtmlPage(name, html);
    pages.push(parsed.page);
    // Targets are tied to the section objects, whose ids may change during reconciliation.
    sources.push({ name, html, targets: new Map(parsed.page.sections.map((sec) => [sec, parsed.targets.get(sec.id)!])) });
    parsed.references.forEach((url) => check(file, url));
    parsed.inlineCss.forEach((css) => readCss(file, css));
    if (!parsed.hasViewport) issues.push({ file, message: 'No viewport meta tag in the source (the generated plugin adds one)' });
    if (!parsed.page.sections.length) issues.push({ file, message: 'No sections detected' });
    if (isSpaShell(html)) {
      issues.push({
        file,
        message: 'Looks like a JS-bundled/SPA shell and could not be pre-rendered. Place rendered static HTML pages in design/.',
      });
    }
  }

  const styleFiles = files.filter((f) => /\.css$/i.test(f));
  for (const file of styleFiles) readCss(file, await readFile(path.join(designDir, file), 'utf8'));

  const schema: SiteSchema = {
    version: SCHEMA_VERSION,
    source: { type: 'html' },
    pages,
    styles: { files: styleFiles, colors: [...colors].sort(), fonts: [...fonts].sort(), breakpoints: [...breakpoints].sort() },
    assets: files
      .filter((f) => !f.endsWith('.html'))
      .map((f) => ({ path: f, kind: KINDS.find(([, pattern]) => pattern.test(f))?.[0] ?? 'other' })),
    issues,
  };
  const { lost, notes } = mergeReviews(schema, saved ?? {});
  warnings.push(...notes);

  // Content is only editable once the developer has analyzed it and saved decisions.
  const analyzed = Boolean(saved?.pages?.length);
  for (const page of schema.pages) {
    const before = saved?.pages?.find((p) => p.name === page.name);
    for (const section of page.sections) {
      const isNew = !before?.sections?.some((s) => s.id === section.id);
      if (analyzed && isNew) section.pending = true;
      if (section.pending) warnings.push(`${page.file}: new section "${section.id}" is static until you run nextpress analyze`);
    }
  }

  const documents: PageDocument[] = sources.map(({ name, html, targets }) => {
    const sections = schema.pages.find((p) => p.name === name)!.sections;
    // Bind against a view in which undecided sections are static; the schema keeps its modes.
    const view = new Map<Section, SectionTargets>();
    const decided = sections.map((section) => {
      const locked = !analyzed || section.pending;
      const copy: Section = locked
        ? { ...section, mode: 'static', repeats: section.repeats.map((r) => ({ ...r, mode: 'static' })) }
        : section;
      view.set(copy, targets.get(section)!);
      return copy;
    });
    return buildDocument(html, { ...context, name, sections: decided, targets: view });
  });

  assertSiteSchema(schema);
  return { schema, documents, warnings, lost };
}
