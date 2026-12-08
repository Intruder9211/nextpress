import { createBroker } from './index.js';

const { FIGMA_CLIENT_ID, FIGMA_CLIENT_SECRET, PUBLIC_URL, PORT = '8787', HOST = '127.0.0.1' } = process.env;
if (!FIGMA_CLIENT_ID || !FIGMA_CLIENT_SECRET || !PUBLIC_URL) {
  console.error('Set FIGMA_CLIENT_ID, FIGMA_CLIENT_SECRET and PUBLIC_URL');
  process.exit(1);
}
createBroker({ clientId: FIGMA_CLIENT_ID, clientSecret: FIGMA_CLIENT_SECRET, publicUrl: PUBLIC_URL }).listen(
  Number(PORT),
  HOST,
  () => console.log(`NEXTPRESS Figma broker listening on ${HOST}:${PORT}`),
);
