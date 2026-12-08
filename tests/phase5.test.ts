import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { dev, killTree } from '@nextpresswp/preview';
import { helperPlugin } from '../packages/preview/dist/helper.js';

describe('preview', () => {
  it('refuses a busy port before touching the project', async () => {
    const server = createServer();
    const port = await new Promise<number>((resolve) => server.listen(0, () => resolve((server.address() as { port: number }).port)));
    await expect(dev('/nowhere', { port, reset: true })).rejects.toThrow(/in use/);
    server.close();
  });

  it('stops a child together with its grandchildren', async () => {
    const script = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
      console.log(c.pid); setInterval(()=>{},1000);`;
    const child = spawn(process.execPath, ['-e', script], { detached: process.platform !== 'win32' });
    const grandchild = await new Promise<number>((resolve) => child.stdout.once('data', (d) => resolve(Number(d))));
    killTree(child);
    const alive = () => {
      try {
        return process.kill(grandchild, 0);
      } catch {
        return false;
      }
    };
    await expect.poll(alive, { timeout: 10_000 }).toBe(false);
  });

  it('names the activation function after the slug', () => {
    expect(helperPlugin('my-website')).toContain('nextpress_my_website_activate();');
  });
});
