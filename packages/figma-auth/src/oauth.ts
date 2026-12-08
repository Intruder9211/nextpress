/**
 * OAuth for a public CLI. Figma requires the client secret for code exchange and refresh,
 * so those two calls go through the NEXTPRESS broker. PKCE and state are generated here.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { saveCredentials, type Credentials } from './store.js';

export const SCOPES = 'file_content:read';

/**
 * Public values of the official NEXTPRESS Figma app. They stay empty until that app is
 * registered, approved and its broker deployed. Neither value is secret.
 */
const OFFICIAL = { clientId: '', brokerUrl: '' };

export interface OAuthConfig {
  clientId: string;
  brokerUrl: string;
}

/** Read from the environment only, so a project folder can never redirect your sign-in. */
export function oauthConfig(env = process.env): OAuthConfig {
  const clientId = env.NEXTPRESS_FIGMA_CLIENT_ID || OFFICIAL.clientId;
  const brokerUrl = (env.NEXTPRESS_FIGMA_BROKER_URL || OFFICIAL.brokerUrl).replace(/\/+$/, '');
  if (!clientId || !brokerUrl) {
    throw new Error(
      'Figma sign-in is not available yet: the NEXTPRESS Figma app is not configured. ' +
        'For local development, set FIGMA_TOKEN (see docs/figma-oauth.md).',
    );
  }
  const url = new URL(brokerUrl);
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('The Figma broker URL must use https');
  }
  return { clientId, brokerUrl };
}

const random = () => randomBytes(32).toString('base64url');

export async function brokerRequest(
  brokerUrl: string,
  route: 'token' | 'refresh',
  body: Record<string, string>,
  fetcher: typeof fetch = fetch,
): Promise<{ access_token: string; refresh_token?: string; expires_in: number }> {
  let response: Response;
  try {
    response = await fetcher(`${brokerUrl}/${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error('Could not reach the NEXTPRESS sign-in service');
  }
  // Response bodies are never included in errors: they may carry tokens.
  if (!response.ok) throw new BrokerError(response.status);
  const data: any = await response.json().catch(() => null);
  if (typeof data?.access_token !== 'string' || !Number.isFinite(data.expires_in)) {
    throw new Error('The sign-in service returned an unexpected response');
  }
  return data;
}

export class BrokerError extends Error {
  constructor(readonly status: number) {
    super(`The sign-in service refused the request (HTTP ${status})`);
  }
}

export function openInBrowser(url: string): void {
  // No shell: the URL's "&" characters must not be interpreted.
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(command, args as string[], { stdio: 'ignore', detached: true })
    .on('error', () => {})
    .unref();
}

export interface ConnectOptions {
  config: OAuthConfig;
  /** Called with the authorization URL, which holds no secrets. */
  open: (url: string) => void;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  fetcher?: typeof fetch;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function connect({ config, open, env, timeoutMs = 300_000, fetcher }: ConnectOptions): Promise<Credentials> {
  const verifier = random();
  const server = createServer();
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  // The port travels inside state so the broker knows where to forward the browser.
  const state = `${(server.address() as { port: number }).port}.${random()}`;

  const authorize = new URL('https://www.figma.com/oauth');
  authorize.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: `${config.brokerUrl}/callback`,
    scope: SCOPES,
    state,
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();

  let timer: NodeJS.Timeout | undefined;
  try {
    const code = await new Promise<string>((resolve, reject) => {
      // Figma sends nothing back when the user declines, so only a timeout ends that case.
      timer = setTimeout(() => reject(new Error('Timed out waiting for approval in the browser')), timeoutMs);
      server.on('request', (request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        const reply = (status: number, text: string) => {
          response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
          response.end(text);
        };
        if (url.pathname !== '/callback') return reply(404, 'Not found');
        // A request with the wrong state is ignored; the real one may still arrive.
        if (!same(url.searchParams.get('state') ?? '', state)) return reply(400, 'Invalid sign-in state');
        const value = url.searchParams.get('code');
        if (!value) {
          reply(400, 'Sign-in was not completed. Return to your terminal.');
          return reject(new Error('Figma did not return an authorization code'));
        }
        reply(200, 'NEXTPRESS received the approval. Return to your terminal.');
        resolve(value);
      });
      open(authorize.toString());
    });

    // Figma's codes expire after 30 seconds, so exchange straight away.
    const token = await brokerRequest(config.brokerUrl, 'token', { code, code_verifier: verifier }, fetcher);
    if (!token.refresh_token) throw new Error('The sign-in service returned no refresh token');
    const credentials: Credentials = {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: Date.now() + token.expires_in * 1000,
      brokerUrl: config.brokerUrl,
    };
    await saveCredentials(credentials, env);
    return credentials;
  } finally {
    clearTimeout(timer);
    server.close();
  }
}
