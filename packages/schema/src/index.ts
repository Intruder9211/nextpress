import { Ajv } from 'ajv';

export const SCHEMA_VERSION = 1;
export const SECTION_TYPES = ['header', 'navigation', 'hero', 'section', 'form', 'footer'] as const;
export type SectionType = (typeof SECTION_TYPES)[number];

export type SectionMode = 'static' | 'editable';
export type RepeatMode = 'static' | 'dynamic';
export type ValueKind = 'text' | 'html' | 'url' | 'attr';

/** Recommended handling; the developer can override it. */
export const recommendMode = (type: SectionType): SectionMode => (type === 'form' ? 'static' : 'editable');

export interface Field {
  id: string;
  type: 'text' | 'link' | 'image';
  /** Visible text, or alt text for images. */
  value: string;
  /** Link target or image source. */
  url?: string;
  /** Stable identity that WordPress values are stored under. Never derived from position. */
  key?: string;
  /** The data-np attribute, when the design names the field itself. */
  marker?: string;
  /** The element's classes, used to recognise it again. */
  hint?: string;
  /** "static" keeps this field fixed inside an editable section. */
  mode?: SectionMode;
}

export interface Repeat {
  selector: string;
  count: number;
  mode?: RepeatMode;
  key?: string;
  marker?: string;
  /** Values seen across items, per field key. */
  samples?: Record<string, string[]>;
  /** Item fields removed from the design. */
  retired?: Field[];
  /** Fields of the first item; the others share its shape. */
  fields: Field[];
}

export interface Section {
  id: string;
  type: SectionType;
  label: string;
  selector: string;
  mode?: SectionMode;
  marker?: string;
  /** Added since the last analyze: stays static until the developer has seen it. */
  pending?: boolean;
  contains: ('navigation' | 'form')[];
  fields: Field[];
  repeats: Repeat[];
  /** Set once a developer corrects the section; re-analysis then keeps type and label. */
  reviewed?: boolean;
}

export interface PageSchema {
  name: string;
  file: string;
  title: string;
  sections: Section[];
  /** Removed content, remembered so its keys are never reused and can return. */
  retired?: { fields: Field[]; repeats: Repeat[] };
}

export interface SiteSchema {
  version: typeof SCHEMA_VERSION;
  source: { type: 'html' | 'figma' };
  pages: PageSchema[];
  retiredPages?: PageSchema[];
  styles: { files: string[]; colors: string[]; fonts: string[]; breakpoints: string[] };
  assets: { path: string; kind: 'style' | 'script' | 'image' | 'font' | 'other' }[];
  issues: { file: string; message: string }[];
}

const strings = { type: 'array', items: { type: 'string' } };
const object = (properties: Record<string, object>, optional: string[] = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
  additionalProperties: false,
});
const list = (items: object) => ({ type: 'array', items });
const text = { type: 'string' };

const sectionMode = { enum: ['static', 'editable'] };
const field = object(
  { id: text, type: { enum: ['text', 'link', 'image'] }, value: text, url: text, mode: sectionMode, key: text, marker: text, hint: text },
  ['url', 'mode', 'key', 'marker', 'hint'],
);
const repeat = object(
  {
    selector: text,
    count: { type: 'integer', minimum: 2 },
    fields: list(field),
    mode: { enum: ['static', 'dynamic'] },
    key: text,
    marker: text,
    samples: { type: 'object', additionalProperties: strings },
    retired: list(field),
  },
  ['mode', 'key', 'marker', 'samples', 'retired'],
);
const section = object(
  {
    id: text,
    type: { enum: [...SECTION_TYPES] },
    label: text,
    selector: text,
    contains: list({ enum: ['navigation', 'form'] }),
    fields: list(field),
    mode: sectionMode,
    repeats: list(repeat),
    reviewed: { type: 'boolean' },
    marker: text,
    pending: { type: 'boolean' },
  },
  ['reviewed', 'mode', 'marker', 'pending'],
);
const page = object(
  { name: text, file: text, title: text, sections: list(section), retired: object({ fields: list(field), repeats: list(repeat) }) },
  ['retired'],
);

export const siteJsonSchema = object({
  version: { const: SCHEMA_VERSION },
  source: object({ type: { enum: ['html', 'figma'] } }),
  pages: list(page),
  retiredPages: list(page),
  styles: object({ files: strings, colors: strings, fonts: strings, breakpoints: strings }),
  assets: list(object({ path: text, kind: { enum: ['style', 'script', 'image', 'font', 'other'] } })),
  issues: list(object({ file: text, message: text })),
}, ['retiredPages']);

const validator = new Ajv({ allErrors: true }).compile(siteJsonSchema);

export function assertSiteSchema(data: unknown): asserts data is SiteSchema {
  if (validator(data)) return;
  const details = (validator.errors ?? []).slice(0, 5).map((e) => `${e.instancePath || '/'} ${e.message}`);
  throw new Error(`Invalid NEXTPRESS schema: ${details.join('; ')}`);
}

export { isGlobal, mergeReviews } from './identity.js';

/** A URL inside the design, or a path under the plugin's assets folder. */
export interface AssetRef {
  url: string;
  local: boolean;
}

export type StyleRef = (AssetRef & { media: string }) | { inline: string; media: string };
export type ScriptRef = AssetRef & { footer: boolean };

/**
 * What a generator needs to reproduce one page. Every design source produces this next to
 * the schema. Markup may contain {{nextpress:assets}} and {{nextpress:page:<name>}}.
 */
export interface ContentField {
  key: string;
  kind: ValueKind;
  label: string;
  /** Original value from the design. */
  value: string;
  /** Header and footer content, shared across pages. */
  global: boolean;
}

export interface ContentRepeat {
  id: string;
  label: string;
  /** Markup of one item, with {{nextpress:item:<key>}} placeholders. */
  template: string;
  /** `value` is the first item's original, used when a record has none. */
  fields: { key: string; kind: ValueKind; label: string; value: string }[];
  items: { title: string; values: Record<string, string> }[];
}

export interface PageDocument {
  fields: ContentField[];
  repeats: ContentRepeat[];
  name: string;
  head: string;
  body: string;
  htmlClass: string;
  bodyAttributes: Record<string, string>;
  styles: StyleRef[];
  scripts: ScriptRef[];
}

export interface Design {
  schema: SiteSchema;
  documents: PageDocument[];
  warnings: string[];
  /** Corrected sections that no longer exist. */
  lost: string[];
}
