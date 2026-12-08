import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SPA_SHELL = /bundler-loading|<div\s+id=["'](?:root|app|__next)["'][^>]*>\s*<\/div>/i;

export function isSpaShell(html: string): boolean {
  return SPA_SHELL.test(html);
}

function findBrowser(): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'];

  for (const candidate of candidates) {
    if (candidate.startsWith('/') || /^[a-zA-Z]:\\/.test(candidate)) {
      if (existsSync(candidate)) return candidate;
    } else {
      return candidate;
    }
  }
  return null;
}

/**
 * Renders a local JS-bundled/SPA HTML file using the system's headless Chrome/Edge.
 * Returns null if no browser is available or rendering fails.
 */
export async function prerenderHtmlFile(filePath: string): Promise<string | null> {
  const browser = findBrowser();
  if (!browser) return null;

  try {
    const { stdout } = await execFileAsync(
      browser,
      ['--headless', '--disable-gpu', '--dump-dom', '--virtual-time-budget=5000', pathToFileURL(filePath).href],
      { timeout: 15_000, maxBuffer: 20 * 1024 * 1024 },
    );
    if (!stdout || !/<html[\s>]/i.test(stdout)) return null;
    return stdout;
  } catch {
    return null;
  }
}
