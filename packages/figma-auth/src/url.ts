export interface FigmaTarget {
  /** File key, or the branch key for a branch URL. */
  key: string;
  nodeId?: string;
}

export function parseFigmaUrl(value: string): FigmaTarget {
  const fail = () => new Error('Not a Figma file URL. Expected https://www.figma.com/design/<key>/<name>');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw fail();
  }
  const match = url.pathname.match(/^\/(?:design|file)\/([A-Za-z0-9]+)(?:\/branch\/([A-Za-z0-9]+))?(?:\/|$)/);
  if (url.protocol !== 'https:' || !['figma.com', 'www.figma.com'].includes(url.hostname) || !match) throw fail();
  const nodeId = url.searchParams.get('node-id');
  return { key: match[2] ?? match[1]!, ...(nodeId && { nodeId: nodeId.replace('-', ':') }) };
}
