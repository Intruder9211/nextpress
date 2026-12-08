import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const CONFIG_FILE = 'nextpress.config.json';
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export interface NextpressConfig {
  name: string;
  slug: string;
  version: string;
  description: string;
  author: string;
  frontPage: string | null;
  source: { type: 'html'; dir: string };
}

/** Keys that `nextpress config set` may change. */
export const EDITABLE_KEYS = ['name', 'version', 'description', 'author', 'frontPage'] as const;

export const slugify = (value: string): string =>
  value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// Header values end up inside a PHP comment block: keep them on one line.
const line = (value: unknown, fallback = ''): string =>
  String(value ?? fallback).replace(/\*\/|<\?|\?>|[\r\n]+/g, ' ').trim();

export function parseConfig(data: unknown): NextpressConfig {
  const fail = (message: string): never => {
    throw new Error(`${CONFIG_FILE}: ${message}`);
  };
  if (typeof data !== 'object' || data === null || Array.isArray(data)) fail('must contain a JSON object');
  const raw = data as Record<string, any>;

  const name = line(raw.name) || fail('"name" is required');
  const slug = String(raw.slug ?? slugify(name));
  if (!SLUG_PATTERN.test(slug)) fail('"slug" must use lowercase letters, numbers and single hyphens');

  const version = line(raw.version, '0.1.0');
  if (!/^\d+(\.\d+){0,2}([-+][\w.]+)?$/.test(version)) fail('"version" must look like 1.0.0');

  const type = raw.source?.type ?? 'html';
  if (type !== 'html') fail(`source.type "${type}" is not supported yet (only "html")`);

  const dir = String(raw.source?.dir ?? 'design');
  const parts = dir.split(/[\\/]/);
  if (path.isAbsolute(dir) || parts.includes('..') || ['', '.', 'src', 'dist'].includes(parts[0]!)) {
    fail('source.dir must be a folder inside the project, other than src or dist');
  }

  return {
    name,
    slug,
    version,
    description: line(raw.description),
    author: line(raw.author),
    frontPage: raw.frontPage ? String(raw.frontPage) : null,
    source: { type: 'html', dir },
  };
}

async function readRaw(root: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path.join(root, CONFIG_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new Error(`${CONFIG_FILE} not found in ${root}. Run this inside a NEXTPRESS project.`);
  }
  try {
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch (error) {
    throw new Error(`${CONFIG_FILE} is not valid JSON: ${(error as Error).message}`);
  }
}

export async function loadConfig(root: string): Promise<NextpressConfig> {
  return parseConfig(await readRaw(root));
}

export async function setConfigValue(root: string, key: string, value: string): Promise<void> {
  if (!(EDITABLE_KEYS as readonly string[]).includes(key)) {
    throw new Error(`"${key}" cannot be set. Choose one of: ${EDITABLE_KEYS.join(', ')}`);
  }
  const next = { ...(await readRaw(root)), [key]: key === 'frontPage' && !value ? null : value };
  parseConfig(next); // never write an invalid file
  await writeFile(path.join(root, CONFIG_FILE), `${JSON.stringify(next, null, 2)}\n`);
}
