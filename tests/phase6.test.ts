import { describe, expect, it } from 'vitest';
import { extractFigmaFileKey, parseFigmaFile, type FigmaFile } from '@nextpresswp/parser-figma';

const sampleFile: FigmaFile = {
  name: 'Landing Design',
  document: {
    id: '0:0',
    name: 'Document',
    type: 'DOCUMENT',
    children: [
      {
        id: '0:1',
        name: 'Home',
        type: 'CANVAS',
        children: [
          {
            id: '1:0',
            name: 'Page',
            type: 'FRAME',
            children: [
              {
                id: '1:1',
                name: 'Header',
                type: 'FRAME',
                children: [
                  {
                    id: '1:2',
                    name: 'Brand',
                    type: 'TEXT',
                    characters: 'NextPressWP',
                    fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.2, b: 0.3 } }],
                    style: { fontFamily: 'Inter', fontSize: 20 },
                  },
                ],
              },
              {
                id: '2:1',
                name: 'Hero Banner',
                type: 'FRAME',
                children: [
                  {
                    id: '2:2',
                    name: 'Headline',
                    type: 'TEXT',
                    characters: 'Build WordPress plugins from Figma',
                    style: { fontFamily: 'Inter', fontSize: 48 },
                  },
                  {
                    id: '2:3',
                    name: 'Hero Photo',
                    type: 'RECTANGLE',
                    fills: [{ type: 'IMAGE', imageRef: 'img-123' }],
                  },
                ],
              },
              {
                id: '3:1',
                name: 'Footer',
                type: 'FRAME',
                children: [
                  {
                    id: '3:2',
                    name: 'Copyright',
                    type: 'TEXT',
                    characters: '© 2026 NextPressWP',
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
};

describe('phase 6: parser-figma', () => {
  it('extracts file keys from URLs and raw keys', () => {
    expect(extractFigmaFileKey('https://www.figma.com/design/AbCdEf123456/My-Design')).toBe('AbCdEf123456');
    expect(extractFigmaFileKey('https://www.figma.com/file/XyZ987654321/Old-Link')).toBe('XyZ987654321');
    expect(extractFigmaFileKey('AbCdEf123456')).toBe('AbCdEf123456');
    expect(() => extractFigmaFileKey('not-a-valid-key')).toThrow(/Invalid Figma URL/);
  });

  it('converts a Figma file into SiteSchema and PageDocument', () => {
    const design = parseFigmaFile(sampleFile);

    expect(design.schema.source.type).toBe('figma');
    expect(design.schema.pages).toHaveLength(1);
    expect(design.schema.pages[0]!.name).toBe('home');
    expect(design.schema.pages[0]!.sections.map((s) => s.type)).toEqual(['header', 'hero', 'footer']);
    expect(design.schema.styles.fonts).toContain('Inter');
    expect(design.schema.styles.colors).toContain('#1a334d');

    const doc = design.documents[0]!;
    expect(doc.name).toBe('home');
    expect(doc.fields.some((f) => f.global && f.value === 'NextPressWP')).toBe(true);
    expect(doc.fields.some((f) => !f.global && f.value === 'Build WordPress plugins from Figma')).toBe(true);
    expect(doc.fields.some((f) => f.kind === 'attr' && f.label === 'hero-photo')).toBe(true);
    expect(doc.body).toContain('{{nextpress:field:');
  });
});
