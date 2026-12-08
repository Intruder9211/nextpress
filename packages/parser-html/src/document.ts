import { parse, serialize, serializeOuter } from 'parse5';
import type { PageDocument, ScriptRef, Section, StyleRef } from '@nextpresswp/schema';
import { bindContent } from './bind.js';
import type { SectionTargets } from './page.js';
import { attr, children, isElement, walk, type Element } from './dom.js';

export interface DocumentContext {
  name: string;
  pageNames: Set<string>;
  assets: Set<string>;
  warn: (message: string) => void;
  /** Sections with the developer's decisions, and where their content sits. */
  sections: Section[];
  targets: Map<Section, SectionTargets>;
}

const decode = (v: string) => {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};
const rawText = (el: Element) => el.childNodes.map((n) => ('value' in n ? n.value : '')).join('');
const isRemote = (url: string) => /^(https?:)?\/\//i.test(url);
const onlyHas = (el: Element, names: string[]) => el.attrs.every((a) => names.includes(a.name));
const JS_TYPES = ['', 'text/javascript', 'application/javascript', 'module'];
const isExecutable = (el: Element) => el.tagName === 'script' && JS_TYPES.includes((attr(el, 'type') ?? '').toLowerCase());

export function buildDocument(html: string, { name, pageNames, assets, warn, sections, targets }: DocumentContext): PageDocument {
  const root = children(parse(html, { sourceCodeLocationInfo: true })).find((c) => c.tagName === 'html')!;
  const head = children(root).find((c) => c.tagName === 'head')!;
  const body = children(root).find((c) => c.tagName === 'body')!;

  /** Relative references to files we ship become placeholders; everything else is untouched. */
  function resolve(url: string): string {
    const value = url.trim();
    if (!value || /^([a-z][a-z0-9+.-]*:|\/|#|\?|\{\{)/i.test(value)) return url;
    const target = value.split(/[?#]/)[0]!;
    const suffix = value.slice(target.length);
    const clean = target.replace(/^(\.\/)+/, '');
    const page = clean.match(/^([^/]+)\.html$/)?.[1];
    if (page && pageNames.has(page)) return `{{nextpress:page:${page}}}${suffix}`;
    return assets.has(decode(clean)) ? `{{nextpress:assets}}/${clean}${suffix}` : url;
  }
  const css = (text: string) =>
    text.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/g, (_, q: string, url: string) => `url(${q}${resolve(url)}${q})`);
  const srcset = (value: string) =>
    value
      .split(/,\s+|,(?=[^\s,]+\s)/)
      .map((candidate) => {
        const [url = '', ...descriptor] = candidate.trim().split(/\s+/);
        return [resolve(url), ...descriptor].join(' ');
      })
      .join(', ');

  const rewrite = (el: Element) => {
    for (const a of el.attrs) {
      if (['src', 'href', 'poster', 'action'].includes(a.name)) a.value = resolve(a.value);
      else if (a.name === 'srcset') a.value = a.value.includes('data:') ? a.value : srcset(a.value);
      else if (a.name === 'style') a.value = css(a.value);
    }
    if (el.tagName === 'style') for (const n of el.childNodes) if ('value' in n) n.value = css(n.value);
    // <template> keeps its children in a separate fragment.
    if ('content' in el) for (const child of children((el as unknown as { content: Element }).content)) for (const e of walk(child)) rewrite(e);
  };

  /** An enqueueable URL: a shipped file or a remote one. */
  const reference = (url: string) => {
    if (isRemote(url)) return { url, local: false };
    const resolved = resolve(url);
    return resolved.startsWith('{{nextpress:assets}}/')
      ? { url: resolved.slice('{{nextpress:assets}}/'.length), local: true }
      : null;
  };

  const all = [...walk(root)];

  // Stylesheets: enqueue all of them or none, so the cascade order never changes.
  const sheets = all.filter(
    (e) => e.tagName === 'style' ? e.parentNode === head : e.tagName === 'link' && attr(e, 'rel')?.toLowerCase() === 'stylesheet',
  );
  const styleRefs: (StyleRef | null)[] = sheets.map((el) => {
    const media = attr(el, 'media') ?? 'all';
    if (el.tagName === 'style') return onlyHas(el, ['media', 'type']) ? { inline: css(rawText(el)), media } : null;
    const ref = reference(attr(el, 'href') ?? '');
    return ref && onlyHas(el, ['rel', 'href', 'media', 'type']) ? { ...ref, media } : null;
  });
  const enqueueStyles = styleRefs.every(Boolean);
  if (!enqueueStyles) warn(`${name}.html: stylesheets stay as written (one has attributes or a path WordPress cannot enqueue)`);

  // Scripts: only plain external files that sit in <head> or at the very end of <body>.
  const scripts = all.filter(isExecutable);
  const tail = new Set<Element>();
  for (const node of [...body.childNodes].reverse()) {
    if (isElement(node)) {
      if (node.tagName !== 'script') break;
      tail.add(node);
    } else if (node.nodeName === '#text' && (node as { value: string }).value.trim()) break;
  }
  const scriptRefs: (ScriptRef | null)[] = scripts.map((el) => {
    const ref = reference(attr(el, 'src') ?? '');
    const placed = el.parentNode === head || tail.has(el);
    return ref && attr(el, 'src') && placed && onlyHas(el, ['src', 'type']) && attr(el, 'type') !== 'module'
      ? { ...ref, footer: el.parentNode !== head }
      : null;
  });
  const enqueueScripts = scriptRefs.every(Boolean);
  if (!enqueueScripts) warn(`${name}.html: scripts stay where they are to preserve execution order and attributes`);

  const moved = new Set<Element>([...(enqueueStyles ? sheets : []), ...(enqueueScripts ? scripts : [])]);
  for (const el of all) rewrite(el);
  const content = bindContent(root, sections, targets, (m) => warn(`${name}.html: ${m}`));
  for (const el of moved) {
    const parent = el.parentNode as Element;
    parent.childNodes.splice(parent.childNodes.indexOf(el), 1);
  }

  const keptAttribute = (n: string) => /^(class|id|style|dir|data-[\w-]+)$/.test(n);
  const dropped = body.attrs.filter((a) => !keptAttribute(a.name)).map((a) => a.name);
  if (dropped.length) warn(`${name}.html: these <body> attributes are not carried over: ${dropped.join(', ')}`);

  // WordPress supplies charset, viewport and title.
  const kept = children(head).filter((e) => ['link', 'style', 'script'].includes(e.tagName));

  return {
    name,
    ...content,
    head: kept.map((e) => serializeOuter(e)).join('\n'),
    body: serialize(body).trim(),
    htmlClass: attr(root, 'class') ?? '',
    bodyAttributes: Object.fromEntries(body.attrs.filter((a) => /^(class|id|style|dir|data-[\w-]+)$/.test(a.name)).map((a) => [a.name, a.value])),
    styles: enqueueStyles ? (styleRefs as StyleRef[]) : [],
    scripts: enqueueScripts ? (scriptRefs as ScriptRef[]) : [],
  };
}
