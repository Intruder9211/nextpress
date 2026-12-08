import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  connect, credentialsFile, deleteCredentials, figmaGet, loadCredentials,
  oauthConfig, parseFigmaUrl, saveCredentials, status,
} from '@nextpresswp/figma-auth';
import { createBroker } from '@nextpresswp/figma-broker';

const SECRET = 'test-client-secret';
let home: string;
let env: NodeJS.ProcessEnv;
let broker: Server;
let brokerUrl: string;
/** What the stand-in for Figma's token endpoints received. */
let upstream: { url: string; headers: any; form: URLSearchParams }[];
let upstreamStatus: number;

const fakeFigma = (async (url: any, init: any) => {
  upstream.push({ url: String(url), headers: init.headers, form: new URLSearchParams(init.body) });
  if (upstreamStatus !== 200) return new Response('{"message":"LEAKY-DETAIL"}', { status: upstreamStatus });
  const refresh = String(url).endsWith('/refresh');
  return Response.json({ access_token: refresh ? 'access-2' : 'access-1', ...(!refresh && { refresh_token: 'refresh-1' }), expires_in: 7776000 });
}) as typeof fetch;

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'nextpress-figma-'));
  env = { ...process.env, NEXTPRESS_HOME: home };
  delete env.FIGMA_TOKEN;
  upstream = [];
  upstreamStatus = 200;
  broker = createBroker({ clientId: 'client-1', clientSecret: SECRET, publicUrl: 'https://broker.example', fetcher: fakeFigma });
  await new Promise<void>((resolve) => broker.listen(0, '127.0.0.1', resolve));
  brokerUrl = `http://127.0.0.1:${(broker.address() as { port: number }).port}`;
});
afterEach(async () => {
  broker.close();
  await rm(home, { recursive: true, force: true });
});

/** Plays the user approving in the browser: Figma redirects to the broker, which forwards. */
const approve = (changeState = (s: string) => s) => async (authorizeUrl: string) => {
  const state = changeState(new URL(authorizeUrl).searchParams.get('state')!);
  const forwarded = await fetch(`${brokerUrl}/callback?code=code-1&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
  const location = forwarded.headers.get('location');
  if (location) await fetch(location);
};

const credentials = (expiresAt: number) => ({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt, brokerUrl });

describe('sign-in', () => {
  it('completes with state and PKCE, keeping the secret on the broker', async () => {
    let authorize = '';
    await connect({
      config: { clientId: 'client-1', brokerUrl },
      env,
      open: (url) => void ((authorize = url), approve()(url)),
    });
    const params = new URL(authorize).searchParams;
    expect(params.get('scope')).toBe('file_content:read');
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(authorize).not.toContain(SECRET);

    const sent = upstream[0]!;
    expect(sent.form.get('redirect_uri')).toBe('https://broker.example/callback');
    expect(createHash('sha256').update(sent.form.get('code_verifier')!).digest('base64url')).toBe(params.get('code_challenge'));
    expect(sent.headers.authorization).toBe(`Basic ${Buffer.from(`client-1:${SECRET}`).toString('base64')}`);
    expect((await loadCredentials(env))!.refreshToken).toBe('refresh-1');
    // On Windows the file is encrypted; elsewhere it is encoded and owner-only.
    const file = await readFile(credentialsFile(env), 'utf8');
    expect(file).not.toContain('access-1');
    expect(file).not.toContain('refresh-1');
  });

  it('ignores a callback with the wrong state', async () => {
    const attempt = connect({
      config: { clientId: 'client-1', brokerUrl },
      env,
      timeoutMs: 1500,
      open: (url) => void approve((s) => `${s}x`)(url),
    });
    await expect(attempt).rejects.toThrow(/Timed out/);
    expect(upstream).toHaveLength(0);
    expect(await loadCredentials(env)).toBeNull();
  });

  it('requires configuration and https, and never reads them from a project', () => {
    expect(() => oauthConfig({})).toThrow(/not available yet/);
    expect(() => oauthConfig({ NEXTPRESS_FIGMA_CLIENT_ID: 'a', NEXTPRESS_FIGMA_BROKER_URL: 'http://evil.example' })).toThrow(/https/);
  });
});

describe('broker', () => {
  const post = (route: string, body: object, headers: Record<string, string> = {}) =>
    fetch(`${brokerUrl}/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('forwards only to the local machine', async () => {
    const get = (query: string) => fetch(`${brokerUrl}/callback?${query}`, { redirect: 'manual' });
    const ok = await get(`code=c&state=5000.${'a'.repeat(30)}`);
    expect(ok.headers.get('location')).toMatch(/^http:\/\/127\.0\.0\.1:5000\/callback\?/);
    for (const state of [`80.${'a'.repeat(30)}`, `5000@evil.example.${'a'.repeat(30)}`, 'nonsense']) {
      expect((await get(`code=c&state=${encodeURIComponent(state)}`)).status).toBe(400);
    }
  });

  it('refuses browsers and exchanges without a PKCE verifier', async () => {
    expect((await post('token', { code: 'c' })).status).toBe(400);
    expect((await post('refresh', { refresh_token: 'r' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect(upstream).toHaveLength(0);
  });

  it('does not relay error details', async () => {
    upstreamStatus = 400;
    const response = await post('refresh', { refresh_token: 'r' });
    expect(await response.text()).toBe('{"error":"figma_refused"}');
  });
});

describe('api requests', () => {
  const api = (replies: number[], seen: any[]) =>
    (async (url: any, init: any) => {
      if (String(url).startsWith(brokerUrl)) return fetch(url, init);
      seen.push(init.headers);
      const code = replies.shift() ?? 200;
      return code === 200 ? Response.json({ name: 'File' }) : new Response('{"err":"access-1"}', { status: code });
    }) as typeof fetch;

  it('refreshes before expiry and keeps the refresh token', async () => {
    await saveCredentials(credentials(Date.now() + 1000), env);
    const seen: any[] = [];
    await figmaGet('/v1/files/abc', { env, fetcher: api([], seen) });
    expect(seen).toEqual([{ authorization: 'Bearer access-2' }]);
    expect(await loadCredentials(env)).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-1' });
  });

  it('retries once when the token was ended early, without leaking it', async () => {
    await saveCredentials(credentials(Date.now() + 1e9), env);
    const error = await figmaGet('/v1/files/abc', { env, fetcher: api([403, 403], []) }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/cannot read this file/);
    expect((error as Error).message).not.toMatch(/access-|refresh-/);
    expect(upstream).toHaveLength(1);
  });

  it('asks to reconnect when refresh is refused', async () => {
    await saveCredentials(credentials(0), env);
    upstreamStatus = 401;
    await expect(figmaGet('/v1/files/abc', { env, fetcher: api([], []) })).rejects.toThrow(/figma connect/);
  });

  it('falls back to FIGMA_TOKEN, and disconnect removes the sign-in', async () => {
    const seen: any[] = [];
    await figmaGet('/v1/files/abc', { env: { ...env, FIGMA_TOKEN: 'pat' }, fetcher: api([], seen) });
    expect(seen).toEqual([{ 'x-figma-token': 'pat' }]);
    await expect(figmaGet('/v1/files/abc', { env })).rejects.toThrow(/Not connected/);
    await saveCredentials(credentials(1), env);
    expect((await status({ env })).method).toBe('oauth');
    expect(await deleteCredentials(env)).toBe(true);
    expect((await status({ env })).method).toBe('none');
  });
});

describe('urls and cli', () => {
  it('accepts only Figma file URLs', () => {
    expect(parseFigmaUrl('https://www.figma.com/design/AbC123/Name?node-id=1-2')).toEqual({ key: 'AbC123', nodeId: '1:2' });
    expect(parseFigmaUrl('https://figma.com/file/AbC/branch/XyZ/Name').key).toBe('XyZ');
    for (const bad of ['https://evil.example/design/abc', 'http://figma.com/design/abc', 'https://figma.com/design/../me', 'abc']) {
      expect(() => parseFigmaUrl(bad), bad).toThrow(/Not a Figma file URL/);
    }
  });

  it('reports status without printing the token', () => {
    const cli = fileURLToPath(new URL('../packages/cli/bin/nextpress.js', import.meta.url));
    const out = execFileSync(process.execPath, [cli, 'figma', 'status'], { env: { ...env, FIGMA_TOKEN: 'SECRET-PAT' } }).toString();
    expect(out).toContain('FIGMA_TOKEN environment variable');
    expect(out).not.toContain('SECRET-PAT');
  });

  it('keeps the broker out of the published CLI', async () => {
    for (const name of ['cli', 'figma-auth', 'create-nextpress', 'core']) {
      const manifest = await readFile(new URL(`../packages/${name}/package.json`, import.meta.url), 'utf8');
      expect(manifest).not.toContain('figma-broker');
    }
  });
});
