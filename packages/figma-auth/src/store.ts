/** Per-user credential storage, always outside any project. */
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export interface Credentials {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** The broker that issued them; the refresh token is only ever sent back there. */
  brokerUrl: string;
}

export function configDir(env = process.env): string {
  if (env.NEXTPRESS_HOME) return env.NEXTPRESS_HOME;
  if (process.platform === 'win32') return path.join(env.APPDATA ?? path.join(homedir(), 'AppData', 'Roaming'), 'nextpress');
  if (process.platform === 'darwin') return path.join(homedir(), 'Library', 'Application Support', 'nextpress');
  return path.join(env.XDG_CONFIG_HOME ?? path.join(homedir(), '.config'), 'nextpress');
}

export const credentialsFile = (env = process.env) => path.join(configDir(env), 'figma-credentials.json');

/** Windows DPAPI through PowerShell: only this user account can decrypt. Data goes over stdin. */
function dpapi(mode: 'protect' | 'unprotect', input: string): string {
  const script =
    mode === 'protect'
      ? '[Console]::In.ReadToEnd().Trim() | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString'
      : "$s = ConvertTo-SecureString ([Console]::In.ReadToEnd().Trim()); [Net.NetworkCredential]::new('', $s).Password";
  const env = { ...process.env };
  // A PowerShell 7 module path would stop Windows PowerShell loading its own modules.
  delete env.PSModulePath;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input,
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0 || !result.stdout.trim()) throw new Error('Windows could not protect or read the credentials');
  return result.stdout.trim();
}

export async function saveCredentials(credentials: Credentials, env = process.env): Promise<void> {
  const file = credentialsFile(env);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const plain = Buffer.from(JSON.stringify(credentials)).toString('base64');
  const stored =
    process.platform === 'win32'
      ? { protection: 'dpapi', data: dpapi('protect', plain) }
      : { protection: 'file-mode', data: plain };
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(stored), { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, file);
}

export async function loadCredentials(env = process.env): Promise<Credentials | null> {
  let text: string;
  try {
    text = await readFile(credentialsFile(env), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('The stored Figma credentials could not be read');
  }
  try {
    const stored = JSON.parse(text);
    const data = stored.protection === 'dpapi' ? dpapi('unprotect', stored.data) : stored.data;
    return JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
  } catch {
    // Never echo the parse error: it can quote the file's contents.
    throw new Error('The stored Figma credentials are unreadable. Run: nextpress figma disconnect, then connect again');
  }
}

export async function deleteCredentials(env = process.env): Promise<boolean> {
  const existed = await readFile(credentialsFile(env)).then(() => true, () => false);
  await rm(credentialsFile(env), { force: true });
  return existed;
}
