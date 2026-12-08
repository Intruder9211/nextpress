import { ui } from '@nextpresswp/core';
import {
  connect,
  credentialsFile,
  deleteCredentials,
  figmaGet,
  oauthConfig,
  openInBrowser,
  parseFigmaUrl,
  status,
} from '@nextpresswp/figma-auth';
import type { Command } from 'commander';

/** Text from a Figma file goes to the terminal without control characters. */
const clean = (value: unknown) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');

export function registerFigma(program: Command): void {
  const figma = program.command('figma').description('connect to Figma (read-only)');

  figma
    .command('connect')
    .description('sign in through your browser')
    .action(async () => {
      ui.banner('figma connect');
      await connect({
        config: oauthConfig(),
        open: (url) => {
          ui.step('Approve access in your browser. If it does not open, visit:');
          console.log(`\n${url}\n`);
          openInBrowser(url);
        },
      });
      ui.done('Connected to Figma (read-only: file_content:read)');
    });

  figma
    .command('status')
    .description('show how NEXTPRESS will authenticate')
    .action(async () => {
      ui.banner('figma status');
      const current = await status();
      if (current.method === 'oauth') {
        ui.done('Connected with Figma sign-in');
        const expired = current.expiresAt <= Date.now();
        ui.hint(`Access token ${expired ? 'expired' : 'expires'} ${new Date(current.expiresAt).toISOString().slice(0, 10)}; it is refreshed automatically`);
        ui.hint(`Stored in ${credentialsFile()}`);
      } else if (current.method === 'pat') {
        ui.done('Using the FIGMA_TOKEN environment variable (local development)');
      } else {
        ui.warn('Not connected. Run: nextpress figma connect');
        process.exitCode = 1;
      }
    });

  figma
    .command('disconnect')
    .description('remove the credentials stored on this computer')
    .action(async () => {
      ui.banner('figma disconnect');
      if (await deleteCredentials()) {
        ui.done('Local credentials removed');
        ui.hint('To also revoke access, remove the app in your Figma account settings.');
      } else ui.warn('No stored credentials');
      if (process.env.FIGMA_TOKEN) ui.warn('FIGMA_TOKEN is still set and will be used');
    });

  figma
    .command('inspect <url>')
    .description('check access to a Figma file and list its pages and frames')
    .action(async (value: string) => {
      ui.banner('figma inspect');
      const { key } = parseFigmaUrl(value);
      const file = await figmaGet(`/v1/files/${key}?depth=2`);
      ui.done(clean(file.name));
      for (const page of file.document?.children ?? []) {
        ui.step(clean(page.name));
        for (const frame of page.children ?? []) ui.hint(`${clean(frame.type)}  ${clean(frame.name)}`);
      }
      ui.hint('Converting Figma designs into plugins is not implemented yet.');
    });
}
