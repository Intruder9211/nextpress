import {
  SCHEMA_VERSION,
  assertSiteSchema,
  isGlobal,
  mergeReviews,
  recommendMode,
  type ContentField,
  type Design,
  type Field,
  type PageDocument,
  type PageSchema,
  type Section,
  type SectionType,
  type SiteSchema,
} from '@nextpresswp/schema';

export interface FigmaColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export interface FigmaPaint {
  type: string;
  visible?: boolean;
  color?: FigmaColor;
  imageRef?: string;
}

export interface FigmaTypeStyle {
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
}

export interface FigmaNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  characters?: string;
  fills?: FigmaPaint[];
  strokes?: FigmaPaint[];
  style?: FigmaTypeStyle;
  children?: FigmaNode[];
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
}

export interface FigmaFile {
  name?: string;
  document: FigmaNode;
}

const SECTION_HINTS: [SectionType, RegExp][] = [
  ['header', /\b(header|topbar|top-bar)\b/i],
  ['navigation', /\b(nav|navigation|menu)\b/i],
  ['hero', /\b(hero|banner|jumbotron)\b/i],
  ['form', /\b(form|contact|subscribe|signup|newsletter)\b/i],
  ['footer', /\b(footer|bottom)\b/i],
];

/** Extracts a Figma file key from a Figma URL or returns the input if already a key. */
export function extractFigmaFileKey(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/figma\.com\/(?:file|design|proto)\/([a-zA-Z0-9]+)/);
  if (match?.[1]) return match[1];
  if (/^[a-zA-Z0-9]{10,}$/.test(trimmed)) return trimmed;
  throw new Error(`Invalid Figma URL or file key: ${input}`);
}

function slugify(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toHex(color: FigmaColor): string {
  const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n * 255))).toString(16).padStart(2, '0');
  return `#${byte(color.r)}${byte(color.g)}${byte(color.b)}`;
}

function inferSectionType(name: string): SectionType {
  for (const [type, pattern] of SECTION_HINTS) {
    if (pattern.test(name)) return type;
  }
  return 'section';
}

function collectTokens(node: FigmaNode, colors: Set<string>, fonts: Set<string>): void {
  if (node.visible === false) return;
  for (const paint of [...(node.fills ?? []), ...(node.strokes ?? [])]) {
    if (paint.visible !== false && paint.type === 'SOLID' && paint.color) {
      colors.add(toHex(paint.color));
    }
  }
  if (node.style?.fontFamily) fonts.add(node.style.fontFamily);
  for (const child of node.children ?? []) collectTokens(child, colors, fonts);
}

function extractFields(
  node: FigmaNode,
  sectionSlug: string,
  fields: Field[],
  seenKeys: Set<string>,
): void {
  if (node.visible === false) return;

  const hasImageFill = (node.fills ?? []).some((p) => p.visible !== false && p.type === 'IMAGE');
  if (node.type === 'TEXT' && typeof node.characters === 'string' && node.characters.trim()) {
    const baseKey = `${sectionSlug}.${slugify(node.name, 'text')}`;
    let key = baseKey;
    let i = 2;
    while (seenKeys.has(key)) key = `${baseKey}-${i++}`;
    seenKeys.add(key);

    fields.push({
      id: `field-${fields.length + 1}`,
      type: 'text',
      value: node.characters.trim(),
      key,
      hint: slugify(node.name, 'text'),
    });
    return;
  }

  if (hasImageFill) {
    const baseKey = `${sectionSlug}.${slugify(node.name, 'image')}`;
    let key = baseKey;
    let i = 2;
    while (seenKeys.has(key)) key = `${baseKey}-${i++}`;
    seenKeys.add(key);

    fields.push({
      id: `field-${fields.length + 1}`,
      type: 'image',
      value: node.name || 'Image',
      url: '',
      key,
      hint: slugify(node.name, 'image'),
    });
    return;
  }

  for (const child of node.children ?? []) {
    extractFields(child, sectionSlug, fields, seenKeys);
  }
}

function renderSectionHtml(section: Section, fields: Field[], global: boolean, docFields: ContentField[]): string {
  const tag = section.type === 'header' ? 'header' : section.type === 'footer' ? 'footer' : section.type === 'navigation' ? 'nav' : 'section';
  const editable = section.mode !== 'static';
  const parts: string[] = [];

  for (const field of fields) {
    const key = field.key ?? field.id;
    const isFieldEditable = editable && field.mode !== 'static';
    if (isFieldEditable) {
      docFields.push({
        key,
        kind: field.type === 'image' ? 'attr' : 'text',
        label: field.hint ?? field.id,
        value: field.type === 'image' ? (field.url ?? '') : field.value,
        global,
      });
    }
    const token = isFieldEditable ? `{{nextpress:field:${key}}}` : escapeHtml(field.value);
    if (field.type === 'image') {
      const src = isFieldEditable ? `{{nextpress:field:${key}}}` : escapeHtml(field.url ?? '');
      parts.push(`  <img src="${src}" alt="${escapeHtml(field.value)}" data-np="${escapeHtml(key)}" />`);
    } else {
      parts.push(`  <p data-np="${escapeHtml(key)}">${token}</p>`);
    }
  }

  return `<${tag} class="np-section np-${section.type}" data-np-section="${escapeHtml(section.id)}">\n${parts.join('\n')}\n</${tag}>`;
}

/** Converts a Figma file JSON response into NextPress's shared Design (SiteSchema + PageDocument[]). */
export function parseFigmaFile(file: FigmaFile, saved?: Partial<SiteSchema>): Design {
  const canvases = (file.document.children ?? []).filter((n) => n.type === 'CANVAS' && n.visible !== false);
  if (!canvases.length) {
    throw new Error('Figma file has no visible pages (CANVAS nodes)');
  }

  const colors = new Set<string>();
  const fonts = new Set<string>();
  const pages: PageSchema[] = [];
  const rawDocs: { name: string; sections: Section[]; docFields: ContentField[]; bodyParts: string[] }[] = [];
  const seenPages = new Set<string>();

  for (const canvas of canvases) {
    let pageName = slugify(canvas.name, 'page');
    let suffix = 2;
    while (seenPages.has(pageName)) pageName = `${slugify(canvas.name, 'page')}-${suffix++}`;
    seenPages.add(pageName);

    collectTokens(canvas, colors, fonts);

    const topNodes = (canvas.children ?? []).filter((n) => n.visible !== false);
    // If a canvas has a single root frame containing sections, unwrap it.
    const sectionNodes =
      topNodes.length === 1 && topNodes[0]!.type === 'FRAME' && (topNodes[0]!.children?.length ?? 0) > 0
        ? topNodes[0]!.children!.filter((n) => n.visible !== false)
        : topNodes;

    const sections: Section[] = [];
    const seenKeys = new Set<string>();
    const sectionFields = new Map<Section, Field[]>();

    for (let i = 0; i < sectionNodes.length; i++) {
      const node = sectionNodes[i]!;
      const type = inferSectionType(node.name);
      const id = `${slugify(node.name, 'section')}-${i + 1}`;
      const fields: Field[] = [];
      extractFields(node, id, fields, seenKeys);

      const section: Section = {
        id,
        type,
        label: node.name || `Section ${i + 1}`,
        selector: `[data-np-section="${id}"]`,
        mode: recommendMode(type),
        contains: type === 'navigation' ? ['navigation'] : type === 'form' ? ['form'] : [],
        fields,
        repeats: [],
      };
      sections.push(section);
      sectionFields.set(section, fields);
    }

    pages.push({
      name: pageName,
      file: `${pageName}.html`,
      title: canvas.name || pageName,
      sections,
    });
    rawDocs.push({ name: pageName, sections, docFields: [], bodyParts: [] });
  }

  const rawSchema: SiteSchema = {
    version: SCHEMA_VERSION,
    source: { type: 'figma' },
    pages,
    styles: {
      files: [],
      colors: [...colors],
      fonts: [...fonts],
      breakpoints: [],
    },
    assets: [],
    issues: [],
  };

  const { schema, lost } = mergeReviews(rawSchema, saved ?? {});
  assertSiteSchema(schema);

  const css = [
    '.np-section { padding: 2rem 1rem; }',
    fonts.size ? `body { font-family: ${[...fonts][0]}, sans-serif; }` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const documents: PageDocument[] = schema.pages.map((page, idx) => {
    const docFields: ContentField[] = [];
    const bodyParts = page.sections.map((section) =>
      renderSectionHtml(section, section.fields, isGlobal(section), docFields),
    );
    return {
      name: page.name,
      fields: docFields,
      repeats: [],
      head: '',
      body: bodyParts.join('\n'),
      htmlClass: '',
      bodyAttributes: {},
      styles: css ? [{ inline: css, media: 'all' }] : [],
      scripts: [],
    };
  });

  return {
    schema,
    documents,
    warnings: [],
    lost,
  };
}
