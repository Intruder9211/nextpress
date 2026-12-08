import {
  SECTION_TYPES,
  assertSiteSchema,
  type SectionMode,
  type SectionType,
  type SiteSchema,
} from '@nextpresswp/schema';

export interface AiOptions {
  env?: NodeJS.ProcessEnv;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  fetcher?: typeof fetch;
}

export interface AiSuggestion {
  id: string;
  type?: SectionType;
  label?: string;
  mode?: SectionMode;
}

const VALID_TYPES = new Set<string>(SECTION_TYPES);
const VALID_MODES = new Set<string>(['static', 'editable']);

/**
 * Uses the user's own OpenAI-compatible API key to refine unreviewed section types, labels, and modes.
 * Never modifies sections marked `reviewed: true`.
 */
export async function refineSchemaWithAi(schema: SiteSchema, options: AiOptions = {}): Promise<{ updated: number }> {
  const env = options.env ?? process.env;
  const apiKey = options.apiKey ?? env.NEXTPRESS_AI_KEY ?? env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('No AI API key found. Set OPENAI_API_KEY or NEXTPRESS_AI_KEY in your environment.');
  }

  const candidates = schema.pages.flatMap((page) =>
    page.sections
      .filter((s) => !s.reviewed)
      .map((s) => ({
        id: s.id,
        type: s.type,
        label: s.label,
        mode: s.mode ?? 'static',
        fields: s.fields.slice(0, 6).map((f) => ({ type: f.type, value: f.value.slice(0, 80) })),
      })),
  );

  if (!candidates.length) return { updated: 0 };

  const baseUrl = (options.baseUrl ?? env.NEXTPRESS_AI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = options.model ?? env.NEXTPRESS_AI_MODEL ?? 'gpt-4o-mini';
  const fetcher = options.fetcher ?? fetch;

  const response = await fetcher(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            `Classify WordPress plugin sections. Valid types: ${SECTION_TYPES.join(', ')}. Valid modes: static, editable. ` +
            'Return JSON: {"suggestions":[{"id":"...","type":"...","label":"...","mode":"..."}]}.',
        },
        {
          role: 'user',
          content: JSON.stringify({ sections: candidates }),
        },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    throw new Error(`AI request failed (${response.status})`);
  }

  const data = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const raw = data.choices?.[0]?.message?.content;
  if (!raw) return { updated: 0 };

  let parsed: { suggestions?: AiSuggestion[] };
  try {
    parsed = JSON.parse(raw) as { suggestions?: AiSuggestion[] };
  } catch {
    throw new Error('AI response was not valid JSON');
  }

  const byId = new Map((parsed.suggestions ?? []).map((s) => [s.id, s]));
  let updated = 0;

  for (const page of schema.pages) {
    for (const section of page.sections) {
      if (section.reviewed) continue;
      const suggestion = byId.get(section.id);
      if (!suggestion) continue;
      if (suggestion.type && VALID_TYPES.has(suggestion.type)) section.type = suggestion.type;
      if (suggestion.label && typeof suggestion.label === 'string' && suggestion.label.trim()) {
        section.label = suggestion.label.trim();
      }
      if (suggestion.mode && VALID_MODES.has(suggestion.mode)) section.mode = suggestion.mode;
      updated++;
    }
  }

  assertSiteSchema(schema);
  return { updated };
}
