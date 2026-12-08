import { parse } from 'parse5';
import { recommendMode, type Field, type PageSchema, type Repeat, type Section, type SectionType } from '@nextpresswp/schema';
import { attr, children, classes, isElement, textOf, walk, type Element } from './dom.js';

const IGNORED = new Set(['script', 'style', 'template', 'noscript', 'link', 'meta']);
const LANDMARKS = new Set(['header', 'nav', 'footer', 'section', 'article', 'aside', 'form']);
const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'blockquote', 'figcaption', 'button', 'span', 'td', 'th']);

/** Where each detected field sits in the source, as character offsets. */
export interface SectionTargets {
  fields: Map<string, number>;
  repeats: { offset: number; fields: Map<string, number> }[][];
}

export interface ParsedPage {
  targets: Map<string, SectionTargets>;
  page: PageSchema;
  /** Every local or remote URL the document loads or links to. */
  references: string[];
  inlineCss: string[];
  hasViewport: boolean;
}

const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/** data-np names content explicitly, so it can be moved and rewritten freely. */
const markerOf = (el: Element) => {
  const value = attr(el, 'data-np');
  return value && /^[\w-]{1,60}$/.test(value) ? value : undefined;
};
const visible = (el: Element) => !IGNORED.has(el.tagName);
const selectorFor = (el: Element) => {
  const id = attr(el, 'id');
  if (id) return `${el.tagName}#${id}`;
  return [el.tagName, ...classes(el)].join('.');
};

/** Top-level blocks of the page, looking through <main> and generic wrappers. */
function blocks(el: Element): Element[] {
  return children(el)
    .filter(visible)
    .flatMap((child) => {
      const inner = children(child).filter(visible);
      const wrapper =
        child.tagName === 'main' ||
        (child.tagName === 'div' && inner.some((c) => LANDMARKS.has(c.tagName) || c.tagName === 'main'));
      return wrapper && inner.length ? blocks(child) : [child];
    });
}

function typeOf(el: Element, state: { hero: boolean }): SectionType {
  const hint = `${attr(el, 'id') ?? ''} ${classes(el).join(' ')}`.toLowerCase();
  const has = (word: string) => new RegExp(`(^|[\\s_-])${word}($|[\\s_-])`).test(hint);
  if (el.tagName === 'header' || has('header')) return 'header';
  if (el.tagName === 'footer' || has('footer')) return 'footer';
  if (el.tagName === 'nav') return 'navigation';
  if (!state.hero && (has('hero') || [...walk(el)].some((e) => e.tagName === 'h1'))) {
    state.hero = true;
    return 'hero';
  }
  return el.tagName === 'form' ? 'form' : 'section';
}

/** Groups of three or more sibling elements with the same tag, classes and child structure. */
function findRepeats(section: Element): { selector: string; parent: Element; items: Element[] }[] {
  const groups: { selector: string; parent: Element; items: Element[] }[] = [];
  const claimed = new Set<Element>();
  for (const parent of walk(section)) {
    if (claimed.has(parent) || parent.tagName === 'nav' || parent.tagName === 'select') continue;
    const bySignature = new Map<string, Element[]>();
    for (const child of children(parent).filter(visible)) {
      const shape = children(child).map((c) => c.tagName).join(',');
      if (!shape) continue; // plain paragraphs and list items are text, not records
      const key = `${selectorFor({ ...child, attrs: child.attrs.filter((a) => a.name !== 'id') })}|${shape}`;
      bySignature.set(key, [...(bySignature.get(key) ?? []), child]);
    }
    for (const [key, items] of bySignature) {
      if (items.length < 3) continue;
      groups.push({ selector: `${selectorFor(parent)} > ${key.split('|')[0]}`, parent, items });
      for (const item of items) for (const el of walk(item)) claimed.add(el);
    }
  }
  return groups;
}

function fieldsOf(root: Element, skip: Set<Element>, offsets = new Map<string, number>()): Field[] {
  let current: Element = root;
  const fields: Field[] = [];
  const counts = new Map<string, number>();
  const add = (tag: string, field: Omit<Field, 'id'>) => {
    const n = (counts.get(tag) ?? 0) + 1;
    counts.set(tag, n);
    const marker = markerOf(current);
    const hint = classes(current).join('.');
    fields.push({ id: `${tag}-${n}`, ...field, ...(marker && { marker }), ...(hint && { hint }) });
    if (current.sourceCodeLocation) offsets.set(`${tag}-${n}`, current.sourceCodeLocation.startOffset);
  };
  const visit = (el: Element) => {
    if (skip.has(el) || !visible(el) || el.tagName === 'svg') return;
    current = el;
    if (el.tagName === 'img') {
      add('image', { type: 'image', value: attr(el, 'alt') ?? '', url: attr(el, 'src') ?? '' });
      return;
    }
    const value = textOf(el);
    const nested = [...walk(el)].slice(1).some((c) => c.tagName === 'img' || c.tagName === 'a' || TEXT_TAGS.has(c.tagName) && c.tagName !== 'span');
    if (el.tagName === 'a' && !nested) {
      if (value) add('link', { type: 'link', value, url: attr(el, 'href') ?? '' });
      return;
    }
    const ownText = el.childNodes.some((n) => !isElement(n) && n.nodeName === '#text' && (n as { value: string }).value.trim());
    if (!nested && value && (TEXT_TAGS.has(el.tagName) || ownText)) {
      add(el.tagName, { type: 'text', value });
      return;
    }
    children(el).forEach(visit);
  };
  visit(root);
  return fields;
}

export function parseHtmlPage(name: string, html: string): ParsedPage {
  const document = parse(html, { sourceCodeLocationInfo: true });
  const htmlEl = children(document).find((c) => c.tagName === 'html')!;
  const all = [...walk(htmlEl)];
  const body = all.find((e) => e.tagName === 'body');
  const title = all.find((e) => e.tagName === 'title');

  const state = { hero: false };
  const used = new Map<string, number>();
  const targets = new Map<string, SectionTargets>();
  const sections: Section[] = (body ? blocks(body) : []).map((el) => {
    const type = typeOf(el, state);
    const base = slug(attr(el, 'id') ?? classes(el)[0] ?? type) || type;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    const id = n === 1 ? base : `${base}-${n}`;
    const groups = findRepeats(el);
    const repeated = new Set(groups.flatMap((g) => g.items));
    const heading = [...walk(el)].find((e) => /^h[1-6]$/.test(e.tagName));
    const inside = [...walk(el)];
    const contains: Section['contains'] = [];
    if (inside.some((e) => e.tagName === 'nav')) contains.push('navigation');
    if (inside.some((e) => e.tagName === 'form')) contains.push('form');
    const target: SectionTargets = { fields: new Map(), repeats: [] };
    targets.set(id, target);
    const repeats: Repeat[] = groups.map((g) => {
      const parsed = g.items.map((item) => {
        const offsets = new Map<string, number>();
        const found = fieldsOf(item, new Set(), offsets);
        return { offset: item.sourceCodeLocation!.startOffset, offsets, found };
      });
      // Items are lined up by tag and class, so an extra element in one item shifts nothing else.
      const slots = (found: Field[]) => {
        const seen = new Map<string, number>();
        return new Map(
          found.map((field) => {
            const shape = field.marker ?? `${field.id.replace(/-\d+$/, '')}.${field.hint ?? ''}`;
            const n = (seen.get(shape) ?? 0) + 1;
            seen.set(shape, n);
            return [`${shape}#${n}`, field];
          }),
        );
      };
      const first = slots(parsed[0]!.found);
      const samples: Record<string, string[]> = {};
      const items = parsed.map((item) => {
        const fields = new Map<string, number>();
        for (const [slot, field] of slots(item.found)) {
          const lead = first.get(slot);
          const offset = item.offsets.get(field.id);
          if (!lead || offset === undefined) continue;
          fields.set(lead.id, offset);
          (samples[lead.id] ??= []).push(field.type === 'image' ? (field.url ?? '') : field.value);
        }
        return { offset: item.offset, fields };
      });
      target.repeats.push(items);
      const marker = markerOf(g.parent);
      return {
        selector: g.selector,
        count: g.items.length,
        mode: 'dynamic',
        ...(marker && { marker }),
        samples,
        fields: parsed[0]!.found,
      };
    });
    return {
      id,
      type,
      label: (heading && textOf(heading).slice(0, 60)) || id,
      selector: selectorFor(el),
      ...(markerOf(el) && { marker: markerOf(el) }),
      mode: recommendMode(type),
      contains,
      fields: fieldsOf(el, repeated, target.fields),
      repeats,
    };
  });

  const references = all.flatMap((el) => {
    const urls = ['src', 'href', 'poster'].map((a) => attr(el, a)).filter((v): v is string => Boolean(v));
    const set = attr(el, 'srcset');
    if (set) urls.push(...set.split(',').map((part) => part.trim().split(/\s+/)[0]!).filter(Boolean));
    return urls;
  });

  return {
    page: {
      name,
      file: `${name}.html`,
      title: (title && textOf(title)) || name.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase()),
      sections,
    },
    references,
    targets,
    inlineCss: all.filter((e) => e.tagName === 'style').map((e) => e.childNodes.map((n) => ('value' in n ? n.value : '')).join('')),
    hasViewport: all.some((e) => e.tagName === 'meta' && attr(e, 'name')?.toLowerCase() === 'viewport'),
  };
}
