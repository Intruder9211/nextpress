import { serialize, serializeOuter, type DefaultTreeAdapterTypes as T } from 'parse5';
import { isGlobal, type ContentField, type ContentRepeat, type Section, type ValueKind } from '@nextpresswp/schema';
import { attr, isElement, walk, type Element } from './dom.js';
import type { SectionTargets } from './page.js';

/** Inline markup that survives wp_kses_post, so it can be edited as text. */
const INLINE = new Set(['a', 'abbr', 'b', 'br', 'code', 'em', 'i', 'mark', 'small', 'span', 'strong', 'sub', 'sup', 'u']);

interface Part {
  key: string;
  kind: ValueKind;
  label: string;
  value: string;
}

const textNode = (value: string, parentNode: Element): T.TextNode => ({ nodeName: '#text', value, parentNode });

const setAttr = (el: Element, name: string, value: string) => {
  const found = el.attrs.find((a) => a.name === name);
  if (found) found.value = value;
  else el.attrs.push({ name, value });
};

/** Replaces one element's editable content with placeholders and returns the original values. */
function bindElement(el: Element, id: string, token: (key: string) => string, warn: (m: string) => void): Part[] {
  const parts: Part[] = [];
  const take = (suffix: string, kind: ValueKind, label: string, value: string) => {
    const key = suffix ? `${id}.${suffix}` : id;
    parts.push({ key, kind, label: `${id} ${label}`.trim(), value });
    return token(key);
  };

  if (el.tagName === 'img') {
    if ((el.parentNode as Element).tagName === 'picture') {
      warn(`${id}: images inside <picture> stay static`);
      return parts;
    }
    setAttr(el, 'src', take('src', 'url', 'image URL', attr(el, 'src') ?? ''));
    setAttr(el, 'alt', take('alt', 'attr', 'alt text', attr(el, 'alt') ?? ''));
    if (attr(el, 'srcset') !== undefined) {
      warn(`${id}: srcset is removed so that a replaced image actually shows`);
      el.attrs = el.attrs.filter((a) => a.name !== 'srcset' && a.name !== 'sizes');
    }
    return parts;
  }

  const inner = [...walk(el)].slice(1);
  if (el.tagName === 'a' && attr(el, 'href') !== undefined) {
    setAttr(el, 'href', take('href', 'url', 'link URL', attr(el, 'href')!));
  }
  if (inner.some((child) => !INLINE.has(child.tagName))) {
    warn(`${id}: its text stays static because it contains <${inner.find((c) => !INLINE.has(c.tagName))!.tagName}>`);
    return parts;
  }
  const value = inner.length
    ? serialize(el).trim()
    : el.childNodes.map((n) => ('value' in n ? n.value : '')).join('').trim();
  if (!value) return parts;
  el.childNodes = [textNode(take('', inner.length ? 'html' : 'text', 'text', value), el)];
  return parts;
}

export interface Bindings {
  fields: ContentField[];
  repeats: ContentRepeat[];
}

export function bindContent(
  root: Element,
  sections: Section[],
  targets: Map<Section, SectionTargets>,
  warn: (message: string) => void,
): Bindings {
  const byOffset = new Map<number, Element>();
  for (const el of walk(root)) {
    if (el.sourceCodeLocation) byOffset.set(el.sourceCodeLocation.startOffset, el);
  }
  const bindings: Bindings = { fields: [], repeats: [] };

  for (const section of sections) {
    const target = targets.get(section);
    if (!target) continue;
    const global = isGlobal(section);

    section.repeats.forEach((repeat, index) => {
      if (repeat.mode !== 'dynamic') return;
      const items = target.repeats[index]!;
      const elements = items.map((item) => byOffset.get(item.offset)!);
      const fields = new Map<string, Part>();
      let template = '';

      // Read every item's values; the first one also becomes the item template.
      const records = items.map((item, i) => {
        const values: Record<string, string> = {};
        for (const field of repeat.fields) {
          const offset = item.fields.get(field.id);
          if (offset === undefined) continue;
          const fieldId = field.key!;
          const el = byOffset.get(offset);
          if (!el) continue;
          for (const part of bindElement(el, fieldId, (key) => `{{nextpress:item:${key}}}`, i ? () => {} : warn)) {
            values[part.key] = part.value;
            if (!i) fields.set(part.key, part);
          }
        }
        if (!i) template = serializeOuter(elements[0]!);
        const title = Object.entries(values).find(([key]) => fields.get(key)?.kind !== 'url')?.[1] ?? '';
        return { title: title.replace(/<[^>]*>/g, '').slice(0, 80) || `Item ${i + 1}`, values };
      });

      const id = repeat.key!;
      const parent = elements[0]!.parentNode as Element;
      const at = parent.childNodes.indexOf(elements[0]!);
      parent.childNodes[at] = textNode(`{{nextpress:repeat:${id}}}`, parent);
      parent.childNodes = parent.childNodes.filter((n) => !(isElement(n) && elements.includes(n)));

      bindings.repeats.push({
        id,
        label: `${section.label} items`,
        template,
        fields: [...fields.values()].map(({ key, kind, label, value }) => ({ key, kind, label, value })),
        items: records,
      });
    });

    if (section.mode !== 'editable') continue;
    for (const field of section.fields) {
      const offset = target.fields.get(field.id);
      const el = offset === undefined ? undefined : byOffset.get(offset);
      if (!el || field.mode === 'static') continue;
      const name = `${section.id} ${field.id}`;
      for (const part of bindElement(el, field.key!, (key) => `{{nextpress:field:${key}}}`, warn)) {
        bindings.fields.push({ ...part, label: part.label.replace(field.key!, name), global });
      }
    }
  }
  return bindings;
}
