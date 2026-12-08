import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkbox, input, select } from '@inquirer/prompts';
import { SCHEMA_FILE, loadConfig, readSavedSchema, ui } from '@nextpresswp/core';
import { refineSchemaWithAi } from '@nextpresswp/ai';
import { figmaGet } from '@nextpresswp/figma-auth';
import { extractFigmaFileKey, parseFigmaFile } from '@nextpresswp/parser-figma';
import { readDesign } from '@nextpresswp/parser-html';
import { SECTION_TYPES, assertSiteSchema, recommendMode, type Section, type SiteSchema } from '@nextpresswp/schema';

function summary(section: Section): string {
  const parts = [`${section.fields.length} field(s)`];
  for (const repeat of section.repeats) parts.push(`${repeat.count} repeating items (${repeat.mode})`);
  parts.push(...section.contains);
  return `${section.type.padEnd(10)} ${(section.mode ?? 'static').padEnd(8)} ${section.id}: ${parts.join(', ')}${section.reviewed ? ' (reviewed)' : ''}`;
}

function print(schema: SiteSchema): void {
  for (const page of schema.pages) {
    ui.step(`${page.file} "${page.title}"`);
    page.sections.forEach((s) => ui.hint(summary(s)));
  }
  console.log();
  const { colors, fonts, breakpoints } = schema.styles;
  ui.done(`${schema.assets.length} asset(s), ${colors.length} color(s), ${fonts.length} font(s), ${breakpoints.length} media query(ies)`);
  for (const issue of schema.issues) ui.warn(`${issue.file}: ${issue.message}`);
}

async function review(schema: SiteSchema): Promise<void> {
  const choices = schema.pages.flatMap((page) => page.sections.map((section) => ({ page: page.name, section })));
  for (;;) {
    const picked = await select({
      message: 'Correct a section',
      choices: [
        { name: 'Done, save', value: -1 },
        ...choices.map((c, i) => ({ name: `${c.page}: ${summary(c.section)}`, value: i })),
      ],
      pageSize: 15,
    });
    if (picked < 0) return;
    const { section } = choices[picked]!;
    const before = section.type;
    section.type = await select({
      message: 'Section type',
      choices: SECTION_TYPES.map((value) => ({ value })),
      default: section.type,
    });
    section.label = (await input({ message: 'Label', default: section.label })).trim() || section.label;
    section.mode = await select({
      message: 'Single content in this section',
      choices: [
        { name: 'Editable in WordPress admin', value: 'editable' as const },
        { name: 'Static', value: 'static' as const },
      ],
      default: section.type === before ? section.mode : recommendMode(section.type),
    });
    if (section.mode === 'editable' && section.fields.length) {
      const editable = await checkbox({
        message: 'Editable fields',
        choices: section.fields.map((f) => ({ name: `${f.id}: ${f.value.slice(0, 50)}`, value: f.key!, checked: f.mode !== 'static' })),
      });
      for (const f of section.fields) f.mode = editable.includes(f.key!) ? 'editable' : 'static';
    }
    for (const repeat of section.repeats) {
      repeat.mode = await select({
        message: `${repeat.count} repeating items (${repeat.selector})`,
        choices: [
          { name: 'Dynamic: manage as records (custom post type)', value: 'dynamic' as const },
          { name: 'Static', value: 'static' as const },
        ],
        default: repeat.mode,
      });
    }
    section.reviewed = true;
  }
}

export async function analyze(root: string, options: { review?: boolean; figma?: string; ai?: boolean }): Promise<void> {
  if (options.review && !process.stdin.isTTY) throw new Error('--review needs an interactive terminal');
  const config = await loadConfig(root);
  const file = path.join(root, SCHEMA_FILE);
  const previous = await readSavedSchema(root);
  const { schema, lost, warnings } = options.figma
    ? parseFigmaFile(await figmaGet(`/v1/files/${extractFigmaFileKey(options.figma)}`), previous)
    : await readDesign(path.join(root, config.source.dir), previous);
  // The developer is looking at the result now, so new sections stop being pending.
  for (const page of schema.pages) for (const section of page.sections) delete section.pending;
  if (options.ai) {
    const { updated } = await refineSchemaWithAi(schema);
    ui.done(`AI refined ${updated} unreviewed section(s)`);
  }

  print(schema);
  warnings.filter((w) => w.includes('treated as') || w.includes('no longer in the design')).forEach(ui.warn);
  for (const id of lost) ui.warn(`A reviewed section no longer exists and its correction was dropped: ${id}`);
  if (options.review) await review(schema);

  assertSiteSchema(schema);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(schema, null, 2)}\n`);
  ui.done(`Saved ${SCHEMA_FILE}`);
  if (!options.review) ui.hint('Correct detected sections with: nextpress analyze --review');
}
