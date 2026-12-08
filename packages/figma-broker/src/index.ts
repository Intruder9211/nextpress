/**
 * The only component that holds the Figma client secret. It stores nothing and logs nothing.
 *   GET  /callback  forwards Figma's redirect to the CLI on the user's own machine
 *   POST /token     exchanges an authorization code (PKCE verifier required)
 *   POST /refresh   issues a new access token
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface BrokerConfig {
  clientId: string;
  clientSecret: string;
  /** Public https origin of this service; the app's redirect URL is <publicUrl>/callback. */
  publicUrl: string;
  fetcher?: typeof fetch;
}

const STATE = /^(\d{4,5})\.[A-Za-z0-9_-]{20,128}$/;
const TOKEN = /^[\w.~+/=-]{1,512}$/;

function send(response: ServerResponse, status: number, body?: object, headers: Record<string, string> = {}): void {
  response.writeHead(status, {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    ...(body && { 'content-type': 'application/json' }),
    ...headers,
  });
  response.end(body ? JSON.stringify(body) : undefined);
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 4096) return null;
  }
  try {
    const value = JSON.parse(text);
    return typeof value === 'object' && value ? value : null;
  } catch {
    return null;
  }
}

export function createBroker({ clientId, clientSecret, publicUrl, fetcher = fetch }: BrokerConfig): Server {
  const redirectUri = `${publicUrl.replace(/\/+$/, '')}/callback`;
  const authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;

  async function figma(response: ServerResponse, route: 'token' | 'refresh', form: Record<string, string>) {
    const upstream = await fetcher(`https://api.figma.com/v1/oauth/${route}`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!upstream.ok) return send(response, upstream.status >= 500 ? 502 : upstream.status, { error: 'figma_refused' });
    const data: any = await upstream.json();
    // Pass on only what the CLI needs.
    send(response, 200, { access_token: data.access_token, refresh_token: data.refresh_token, expires_in: data.expires_in });
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://broker');
    if (request.method === 'GET' && url.pathname === '/callback') {
      const state = url.searchParams.get('state') ?? '';
      const port = Number(state.match(STATE)?.[1]);
      const code = url.searchParams.get('code') ?? '';
      if (!(port >= 1024 && port <= 65535) || !TOKEN.test(code)) return send(response, 400, { error: 'invalid_request' });
      // The destination host is fixed: this can only ever reach the visitor's own machine.
      const location = `http://127.0.0.1:${port}/callback?${new URLSearchParams({ code, state })}`;
      return send(response, 302, undefined, { location });
    }

    if (request.method !== 'POST' || !['/token', '/refresh'].includes(url.pathname)) {
      return send(response, 404, { error: 'not_found' });
    }
    // Only the CLI calls these. Browsers send Origin, and are refused.
    if (request.headers.origin || !request.headers['content-type']?.startsWith('application/json')) {
      return send(response, 403, { error: 'forbidden' });
    }
    const body = await readJson(request);
    const valid = (name: string) => typeof body?.[name] === 'string' && TOKEN.test(body[name] as string);

    if (url.pathname === '/token') {
      if (!valid('code') || !valid('code_verifier')) return send(response, 400, { error: 'invalid_request' });
      return figma(response, 'token', {
        redirect_uri: redirectUri,
        code: body!.code as string,
        grant_type: 'authorization_code',
        code_verifier: body!.code_verifier as string,
      });
    }
    if (!valid('refresh_token')) return send(response, 400, { error: 'invalid_request' });
    return figma(response, 'refresh', { refresh_token: body!.refresh_token as string });
  }

  return createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) send(response, 502, { error: 'upstream_unavailable' });
    });
  });
}
