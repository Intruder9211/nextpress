import { createHash } from 'node:crypto';
import type { PageDocument, ValueKind } from '@nextpresswp/schema';

interface StoredField {
  kind: ValueKind;
  label: string;
  default: string;
  scope: 'global' | 'page';
  store: string;
  /** Other names this value may have been saved under by an earlier build. */
  aliases: string[];
}

export interface Content {
  name: string;
  pages: Record<string, Record<string, StoredField>>;
  repeats: Record<
    string,
    {
      post_type: string;
      label: string;
      template: string;
      fields: Record<string, { kind: ValueKind; label: string; default: string }>;
      items: { title: string; values: Record<string, string> }[];
    }
  >;
}

export function buildContent(name: string, slug: string, documents: PageDocument[]): Content {
  const content: Content = { name, pages: {}, repeats: {} };

  // A header or footer field is edited once when every page has the same original value.
  const defaults = new Map<string, Set<string>>();
  for (const doc of documents) {
    for (const f of doc.fields) {
      if (f.global) defaults.set(f.key, (defaults.get(f.key) ?? new Set()).add(f.value));
    }
  }

  for (const doc of documents) {
    const fields: Content['pages'][string] = {};
    for (const f of doc.fields) {
      const shared = f.global && defaults.get(f.key)!.size === 1;
      const form = (key: string) => key.replace(/\./g, '__');
      const common = form(f.key);
      const own = form(`${doc.name}--${f.key}`);
      fields[f.key] = {
        kind: f.kind,
        label: f.global && !shared ? `${doc.name}: ${f.label}` : f.label,
        default: f.value,
        scope: f.global ? 'global' : 'page',
        // PHP uses these as form array keys, so no dots or brackets.
        store: f.global && !shared ? own : common,
        aliases: f.global ? [shared ? own : common] : [],
      };
    }
    content.pages[doc.name] = fields;

    for (const repeat of doc.repeats) {
      // Post type names are limited to 20 characters.
      const hash = createHash('sha1').update(`${slug}/${doc.name}/${repeat.id}`).digest('hex').slice(0, 10);
      content.repeats[`${doc.name}.${repeat.id}`] = {
        post_type: `np_${hash}`,
        label: repeat.label,
        template: repeat.template,
        fields: Object.fromEntries(repeat.fields.map((f) => [f.key, { kind: f.kind, label: f.label, default: f.value }])),
        items: repeat.items,
      };
    }
  }
  return content;
}
