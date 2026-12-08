/**
 * Stable identity for content. A key is assigned once, saved in content-schema.json and
 * carried to later parses by matching markers and content, never by position alone.
 * WordPress values are stored under these keys, so a wrong match is worse than no match:
 * when a pairing is ambiguous the content is treated as new and the old key is retired.
 */
import { createHash } from 'node:crypto';
import { recommendMode, type Field, type PageSchema, type Repeat, type Section, type SiteSchema } from './index.js';

type Signature<T> = (item: T) => string | undefined;
interface Pairing<O, N> {
  olds: Set<O>;
  news: Set<N>;
  pairs: Map<N, O>;
}

const pairing = <O, N>(olds: O[], news: N[]): Pairing<O, N> => ({ olds: new Set(olds), news: new Set(news), pairs: new Map() });

function take<O, N>(p: Pairing<O, N>, old: O, next: N): void {
  p.pairs.set(next, old);
  p.olds.delete(old);
  p.news.delete(next);
}

/**
 * Pairs items whose signatures are equal. With `inOrder`, equally sized groups of identical
 * items are paired in document order; otherwise only one-to-one signatures match.
 */
function match<O, N>(p: Pairing<O, N>, oldSig: Signature<O>, newSig: Signature<N>, inOrder = false): [O, N][] {
  const group = <T>(items: Set<T>, sig: Signature<T>) => {
    const map = new Map<string, T[]>();
    for (const item of items) {
      const key = sig(item);
      if (key !== undefined) map.set(key, [...(map.get(key) ?? []), item]);
    }
    return map;
  };
  const made: [O, N][] = [];
  const news = group(p.news, newSig);
  for (const [key, olds] of group(p.olds, oldSig)) {
    const found = news.get(key);
    if (!found || found.length !== olds.length || (!inOrder && olds.length !== 1)) continue;
    olds.forEach((old, i) => {
      take(p, old, found[i]!);
      made.push([old, found[i]!]);
    });
  }
  return made;
}

/** Pairs each new item with the old one it clearly overlaps most. */
function matchByOverlap<O, N>(p: Pairing<O, N>, oldValues: (o: O) => string[], newValues: (n: N) => string[]): void {
  for (const next of [...p.news]) {
    const wanted = new Set(newValues(next));
    const scored = [...p.olds]
      .map((old) => ({ old, score: oldValues(old).filter((v) => v && wanted.has(v)).length }))
      .sort((a, b) => b.score - a.score);
    if (scored[0] && scored[0].score > 0 && scored[0].score !== scored[1]?.score) take(p, scored[0].old, next);
  }
}

const tagOf = (f: Field) => f.id.replace(/-\d+$/, '');
const content = (f: Field) => JSON.stringify([tagOf(f), f.value, f.url ?? '']);
const marker = (item: { marker?: string }) => item.marker;
const hash = (...parts: string[]) => createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 10);

/** A key no active or retired item uses; deterministic for the same input. */
function newKey(prefix: string, used: Set<string>, ...parts: string[]): string {
  let key = '';
  for (let n = 0; !key || used.has(key); n++) key = `${prefix}_${hash(...parts, String(n))}`;
  used.add(key);
  return key;
}

const markerKey = (name: string, used: Set<string>): string | undefined => {
  const key = `np_${name}`;
  if (used.has(key)) return undefined;
  used.add(key);
  return key;
};

export const isGlobal = (section: Section): boolean => ['header', 'footer', 'navigation'].includes(section.type);

/** Fills in keys that schemas written before stable keys did not store. */
function upgrade(page: PageSchema): PageSchema {
  const copy = structuredClone(page);
  for (const section of copy.sections ?? []) {
    for (const field of section.fields ?? []) field.key ??= `${section.id}.${field.id}`;
    (section.repeats ?? []).forEach((repeat, i) => {
      repeat.key ??= `${section.id}.${i + 1}`;
      for (const field of repeat.fields ?? []) field.key ??= field.id;
    });
  }
  return copy;
}

const samplesOf = (repeat: Repeat, field: Field) => repeat.samples?.[field.key!] ?? [field.value];
const allSamples = (repeat: Repeat) => (repeat.fields ?? []).flatMap((f) => samplesOf(repeat, f));

/** Gives a parsed repeat's item fields the keys of the saved repeat it continues. */
function reconcileItemFields(next: Repeat, old: Repeat | undefined, notes: string[], where: string): void {
  // Samples are keyed by the parser's ids until the final keys are known.
  const parsed = next.samples ?? {};
  const p = pairing([...(old?.fields ?? []), ...(old?.retired ?? [])], next.fields);
  match(p, marker, marker);
  matchByOverlap(p, (f) => samplesOf(old!, f), (f) => parsed[f.id] ?? [f.value]);
  const shape = (f: Field) => (f.hint ? `${tagOf(f)}.${f.hint}` : undefined);
  match(p, shape, shape);
  for (const [was, now] of match(p, tagOf, tagOf)) notes.push(`${where}: item "${now.value}" treated as an edit of "${was.value}"`);

  const used = new Set([...(old?.fields ?? []), ...(old?.retired ?? [])].map((f) => f.key!));
  const samples: Record<string, string[]> = {};
  for (const field of next.fields) {
    const was = p.pairs.get(field);
    field.key = was?.key ?? (field.marker && markerKey(field.marker, used)) ?? newKey('i', used, field.id, field.value);
    samples[field.key] = parsed[field.id] ?? [field.value];
  }
  next.samples = samples;
  if (p.olds.size) next.retired = [...p.olds];
}

function reconcilePage(next: PageSchema, previous: PageSchema | undefined, notes: string[], lost: string[]): void {
  const old = previous ? upgrade(previous) : undefined;
  const oldSections = old?.sections ?? [];
  const retired = old?.retired ?? { fields: [], repeats: [] };

  const oldFields = oldSections.flatMap((section) => section.fields.map((field) => ({ field, section })));
  const newFields = next.sections.flatMap((section) => section.fields.map((field) => ({ field, section })));
  type Entry = (typeof newFields)[number];
  const fields = pairing<Entry, Entry>(oldFields, newFields);
  const byContent = (e: Entry) => content(e.field);
  match(fields, (e) => e.field.marker, (e) => e.field.marker);
  match(fields, byContent, byContent);

  // Sections are recognised by marker, HTML id, or the content they still hold.
  const sections = pairing<Section, Section>(oldSections, next.sections);
  match(sections, marker, marker);
  const htmlId = (s: Section) => (s.selector.includes('#') ? s.selector : undefined);
  match(sections, htmlId, htmlId);
  const votes = (s: Section) => s.fields.map(content).concat((s.repeats ?? []).flatMap(allSamples));
  matchByOverlap(sections, votes, votes);
  match(sections, (s) => s.selector, (s) => s.selector, true);

  /** Applies rules to the still unmatched fields of each recognised section pair. */
  const withinSections = (apply: (local: Pairing<Entry, Entry>, section: Section, was: Section) => void) => {
    for (const [section, was] of sections.pairs) {
      const local = pairing<Entry, Entry>(
        [...fields.olds].filter((e) => e.section === was),
        [...fields.news].filter((e) => e.section === section),
      );
      apply(local, section, was);
      for (const [b, a] of local.pairs) take(fields, a, b);
    }
  };
  withinSections((local) => void match(local, byContent, byContent, true));

  // Content that was removed earlier and has come back keeps its old key. Exact evidence
  // like this must be used before any approximate matching.
  const returning = pairing<Field, Entry>(retired.fields, [...fields.news]);
  match(returning, marker, (e) => e.field.marker);
  match(returning, content, byContent);
  for (const entry of returning.pairs.keys()) fields.news.delete(entry);

  // Approximate matches need proof that the two sections really are the same one: sharing
  // only a tag name such as <section> is not enough.
  withinSections((local, section, was) => {
    const anchored =
      (section.marker !== undefined && section.marker === was.marker) ||
      (htmlId(section) !== undefined && htmlId(section) === htmlId(was)) ||
      [...fields.pairs].some(([now, before]) => now.section === section && before.section === was);
    if (!anchored) return;
    const url = (e: Entry) => (e.field.url && e.field.url !== '#' ? `${tagOf(e.field)} ${e.field.url}` : undefined);
    const text = (e: Entry) => (e.field.value ? `${tagOf(e.field)} ${e.field.value}` : undefined);
    const hint = (e: Entry) => (e.field.hint ? `${tagOf(e.field)}.${e.field.hint}` : undefined);
    match(local, url, url);
    match(local, text, text);
    match(local, hint, hint);
    for (const [a, b] of match(local, (e) => tagOf(e.field), (e) => tagOf(e.field))) {
      notes.push(`${next.file}: "${b.field.value}" treated as an edit of "${a.field.value}"; saved content follows it`);
    }
  });

  const used = new Set([...oldFields.map((e) => e.field.key!), ...retired.fields.map((f) => f.key!)]);
  for (const entry of newFields) {
    const was = fields.pairs.get(entry)?.field ?? returning.pairs.get(entry);
    const { field, section } = entry;
    if (was) {
      field.key = was.key;
      if (was.mode) field.mode = was.mode;
    } else {
      field.key =
        (field.marker && markerKey(field.marker, used)) ??
        // Header and footer keys ignore the page, so identical fields are shared.
        newKey('f', used, isGlobal(section) ? section.type : next.name, content(field));
    }
  }

  const usedIds = new Set(sections.pairs.size ? [...sections.pairs.values()].map((s) => s.id) : []);
  for (const section of next.sections) {
    const was = sections.pairs.get(section);
    if (was) {
      section.id = was.id;
      section.mode = was.mode ?? recommendMode(was.reviewed ? was.type : section.type);
      if (was.reviewed) Object.assign(section, { type: was.type, label: was.label, reviewed: true });
      if (was.pending) section.pending = true;
    }
  }
  for (const section of next.sections.filter((s) => !sections.pairs.has(s))) {
    const base = section.id;
    for (let n = 2; usedIds.has(section.id); n++) section.id = `${base}-${n}`;
    usedIds.add(section.id);
  }

  const oldRepeats = oldSections.flatMap((s) => s.repeats ?? []).concat(retired.repeats);
  const newRepeats = next.sections.flatMap((s) => s.repeats);
  const repeats = pairing(oldRepeats, newRepeats);
  const parsedSamples = (r: Repeat) => Object.values(r.samples ?? {}).flat();
  match(repeats, marker, marker);
  matchByOverlap(repeats, allSamples, parsedSamples);
  match(repeats, (r) => r.selector, (r) => r.selector);

  const usedRepeats = new Set(oldRepeats.map((r) => r.key!));
  for (const section of next.sections) {
    for (const repeat of section.repeats) {
      const was = repeats.pairs.get(repeat);
      repeat.key =
        was?.key ??
        (repeat.marker && markerKey(repeat.marker, usedRepeats)) ??
        newKey('r', usedRepeats, next.name, ...parsedSamples(repeat));
      if (was?.mode) repeat.mode = was.mode;
      reconcileItemFields(repeat, was, notes, next.file);
    }
  }

  const keptKeys = new Set(next.sections.flatMap((s) => s.fields.map((f) => f.key)));
  const gone = {
    fields: retired.fields.filter((f) => !keptKeys.has(f.key)).concat([...fields.olds].map((e) => e.field).filter((f) => !keptKeys.has(f.key))),
    repeats: [...repeats.olds],
  };
  if (gone.fields.length || gone.repeats.length) next.retired = gone;
  for (const e of fields.olds) {
    if (!keptKeys.has(e.field.key)) notes.push(`${next.file}: "${e.field.value}" is no longer in the design; its saved content is kept, not shown`);
  }
  for (const section of sections.olds) if (section.reviewed) lost.push(`${next.name} / ${section.id}`);
}

/** Header and footer fields that match another page's use that page's key. */
function shareGlobalKeys(schema: SiteSchema, previous: Map<string, PageSchema>): void {
  const known = new Map<string, string>();
  const globals = (page: PageSchema) => page.sections.filter(isGlobal).flatMap((s) => s.fields);
  for (const page of previous.values()) {
    for (const field of globals(upgrade(page))) known.set(content(field), field.key!);
  }
  for (const page of schema.pages) {
    if (previous.has(page.name)) continue;
    const used = new Set<string>();
    for (const field of globals(page)) {
      const key = known.get(content(field));
      if (key && !used.has(key)) field.key = key;
      used.add(field.key!);
    }
  }
}

/**
 * Carries identity and earlier decisions into a fresh parse, changing `next` in place.
 * Modes are kept; type and label only when the developer corrected them.
 */
export function mergeReviews(
  next: SiteSchema,
  previous: Partial<SiteSchema>,
): { schema: SiteSchema; lost: string[]; notes: string[] } {
  const lost: string[] = [];
  const notes: string[] = [];
  const known = new Map([...(previous.retiredPages ?? []), ...(previous.pages ?? [])].map((p) => [p.name, p]));
  for (const page of next.pages) reconcilePage(page, known.get(page.name), notes, lost);
  shareGlobalKeys(next, known);

  const present = new Set(next.pages.map((p) => p.name));
  const retiredPages = [...known.values()].filter((p) => !present.has(p.name));
  if (retiredPages.length) next.retiredPages = retiredPages;
  return { schema: next, lost, notes };
}
