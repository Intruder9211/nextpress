import { describe, expect, it } from 'vitest';
import { refineSchemaWithAi } from '@nextpresswp/ai';
import { SCHEMA_VERSION, type SiteSchema } from '@nextpresswp/schema';

function makeSchema(): SiteSchema {
  return {
    version: SCHEMA_VERSION,
    source: { type: 'html' },
    pages: [
      {
        name: 'index',
        file: 'index.html',
        title: 'Home',
        sections: [
          {
            id: 'box-1',
            type: 'section',
            label: 'box-1',
            selector: '.box-1',
            mode: 'static',
            contains: [],
            fields: [{ id: 'f1', type: 'text', value: 'Welcome to NextPressWP' }],
            repeats: [],
          },
          {
            id: 'locked-1',
            type: 'footer',
            label: 'Site Footer',
            selector: 'footer',
            mode: 'editable',
            reviewed: true,
            contains: [],
            fields: [],
            repeats: [],
          },
        ],
      },
    ],
    styles: { files: [], colors: [], fonts: [], breakpoints: [] },
    assets: [],
    issues: [],
  };
}

describe('phase 7: optional ai', () => {
  it('requires an API key', async () => {
    await expect(refineSchemaWithAi(makeSchema(), { env: {} })).rejects.toThrow(/No AI API key/);
  });

  it('refines unreviewed sections and preserves reviewed ones', async () => {
    const schema = makeSchema();
    const fetcher = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  suggestions: [
                    { id: 'box-1', type: 'hero', label: 'Hero Welcome', mode: 'editable' },
                    { id: 'locked-1', type: 'header', label: 'Should Not Change', mode: 'static' },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    const result = await refineSchemaWithAi(schema, {
      apiKey: 'test-key',
      fetcher: fetcher as typeof fetch,
    });

    expect(result.updated).toBe(1);
    expect(schema.pages[0]!.sections[0]!.type).toBe('hero');
    expect(schema.pages[0]!.sections[0]!.label).toBe('Hero Welcome');
    expect(schema.pages[0]!.sections[0]!.mode).toBe('editable');
    expect(schema.pages[0]!.sections[1]!.type).toBe('footer');
    expect(schema.pages[0]!.sections[1]!.label).toBe('Site Footer');
  });
});
