import { execSync } from 'node:child_process';

export const MIN_NODE = '22.12.0';

export interface Check {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
}

export const isAtLeast = (version: string, minimum: string): boolean =>
  version.localeCompare(minimum, undefined, { numeric: true }) >= 0;

function versionOf(command: string): string | null {
  try {
    const out = execSync(command, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 }).toString();
    return out.match(/\d+\.\d+\.\d+/)?.[0] ?? null;
  } catch {
    return null;
  }
}

export function runDoctor(): Check[] {
  const node = process.versions.node;
  const npm = versionOf('npm --version');
  const php = versionOf('php --version');
  return [
    isAtLeast(node, MIN_NODE)
      ? { name: 'Node.js', status: 'ok', detail: node }
      : { name: 'Node.js', status: 'fail', detail: `${node} found, ${MIN_NODE} or newer is required` },
    npm ? { name: 'npm', status: 'ok', detail: npm } : { name: 'npm', status: 'fail', detail: 'not found on PATH' },
    php
      ? { name: 'PHP', status: 'ok', detail: php }
      : { name: 'PHP', status: 'warn', detail: 'not found (optional: preview uses WordPress Playground)' },
  ];
}
