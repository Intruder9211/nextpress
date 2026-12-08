/** Chooses how to authenticate and performs read-only Figma API requests. */
import { brokerRequest, BrokerError } from './oauth.js';
import { loadCredentials, saveCredentials, type Credentials } from './store.js';

const API = 'https://api.figma.com';
/** Refresh this long before expiry. */
const MARGIN = 5 * 60_000;

export interface Options {
  env?: NodeJS.ProcessEnv;
  fetcher?: typeof fetch;
}

export type Status =
  | { method: 'oauth'; expiresAt: number }
  | { method: 'pat' }
  | { method: 'none' };

export async function status({ env = process.env }: Options = {}): Promise<Status> {
  const credentials = await loadCredentials(env);
  if (credentials) return { method: 'oauth', expiresAt: credentials.expiresAt };
  return env.FIGMA_TOKEN ? { method: 'pat' } : { method: 'none' };
}

export async function refresh(credentials: Credentials, { env, fetcher }: Options = {}): Promise<Credentials> {
  let token;
  try {
    token = await brokerRequest(credentials.brokerUrl, 'refresh', { refresh_token: credentials.refreshToken }, fetcher);
  } catch (error) {
    if (error instanceof BrokerError && [400, 401, 403].includes(error.status)) {
      throw new Error('Your Figma sign-in is no longer valid. Run: nextpress figma connect');
    }
    throw error;
  }
  // Figma reuses the refresh token and does not send it again.
  const next = {
    ...credentials,
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? credentials.refreshToken,
    expiresAt: Date.now() + token.expires_in * 1000,
  };
  await saveCredentials(next, env);
  return next;
}

/** `path` is appended to the Figma API origin, the only place a token is ever sent. */
export async function figmaGet(path: `/v1/${string}`, options: Options = {}): Promise<any> {
  const { env = process.env, fetcher = fetch } = options;
  let credentials = await loadCredentials(env);
  if (!credentials && !env.FIGMA_TOKEN) {
    throw new Error('Not connected to Figma. Run: nextpress figma connect');
  }
  if (credentials && credentials.expiresAt - Date.now() < MARGIN) credentials = await refresh(credentials, options);

  const send = async () => {
    const headers: Record<string, string> = credentials
      ? { authorization: `Bearer ${credentials.accessToken}` }
      : { 'x-figma-token': env.FIGMA_TOKEN! };
    try {
      return await fetcher(`${API}${path}`, { headers, redirect: 'error', signal: AbortSignal.timeout(60_000) });
    } catch {
      // Underlying errors can describe the request, headers included.
      throw new Error('Could not reach the Figma API');
    }
  };

  let response = await send();
  // Figma keeps one access token per app and user, so a refresh elsewhere ends this one early.
  if (credentials && (response.status === 401 || response.status === 403)) {
    credentials = await refresh(credentials, options);
    response = await send();
  }
  if (response.ok) return response.json();
  const wait = response.headers.get('retry-after');
  const reasons: Record<number, string> = {
    401: 'Figma rejected the sign-in. Run: nextpress figma connect',
    403: 'Your Figma account cannot read this file, or the token lacks file_content:read',
    404: 'Figma file not found. Check the URL and that your account has access',
    429: `Figma rate limit reached. Try again${wait && /^\d+$/.test(wait) ? ` in ${wait} seconds` : ' later'}`,
  };
  throw new Error(reasons[response.status] ?? `Figma request failed (HTTP ${response.status})`);
}
