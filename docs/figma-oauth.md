# Figma authentication

**Status: not production-ready.** The flow is built and tested against a stand-in for Figma. It has not run against real Figma, and no NEXTPRESS Figma app is registered, published or approved.

HTML/CSS projects need none of this.

## Commands

| Command | Purpose |
| --- | --- |
| `nextpress figma connect` | Sign in through the browser |
| `nextpress figma status` | Show which authentication will be used |
| `nextpress figma inspect <url>` | Read a file you can access and list its pages and frames |
| `nextpress figma disconnect` | Delete the credentials on this computer |

Converting Figma designs into plugins is not implemented yet.

## How sign-in works

1. The CLI starts a listener on `127.0.0.1` (random port) and creates a random `state` and PKCE verifier.
2. The browser opens Figma, requesting only `file_content:read`.
3. Figma redirects to the broker's `/callback`, which forwards to `127.0.0.1`.
4. The CLI checks `state`, then sends the code and verifier to the broker's `/token`.
5. The broker adds the client secret and calls Figma. The tokens return to the CLI.

The broker exists because Figma requires the client secret for code exchange and refresh. It stores and logs nothing, but tokens do pass through it, so whoever runs it must be trusted. Figma file contents go directly from Figma to your computer.

Access tokens are refreshed shortly before expiry, or once after a rejected request. Figma keeps one access token per app and user, so refreshing on one computer ends the other's token; it then refreshes itself.

## Where credentials are stored

| System | Location | Protection |
| --- | --- | --- |
| Windows | `%APPDATA%\nextpress\` | Encrypted for your Windows account (DPAPI) |
| macOS | `~/Library/Application Support/nextpress/` | File readable by your user only; **not encrypted** |
| Linux | `~/.config/nextpress/` | File readable by your user only; **not encrypted** |

Nothing is written into the project. `disconnect` deletes the local file; to revoke access as well, remove the app in your Figma account settings.

## Local development with a personal token

Create a token in Figma with only file content read access and set `FIGMA_TOKEN` in your shell. A stored sign-in takes priority. NEXTPRESS never saves this token.

## Maintainer setup

### 1. Register the app

At <https://www.figma.com/developers/apps>, create an app under your team or organization. Add the redirect URL `https://<broker-host>/callback` and only the scope `file_content:read`.

### 2. Deploy the broker (`packages/figma-broker`)

```bash
npm run build
FIGMA_CLIENT_ID=... FIGMA_CLIENT_SECRET=... PUBLIC_URL=https://<broker-host> HOST=0.0.0.0 PORT=8787 \
  node packages/figma-broker/dist/server.js
```

- Keep the secret in the host's secret manager. Never commit it.
- Serve it over HTTPS only (terminate TLS in front of it).
- Add rate limiting in front of it; it has none.
- Disable query-string logging for `/callback` in any proxy.

### 3. Test before publishing

A draft app cannot act for other users. Test with your own account:

```bash
NEXTPRESS_FIGMA_CLIENT_ID=... NEXTPRESS_FIGMA_BROKER_URL=https://<broker-host> nextpress figma connect
```

Publishing the app as **private** covers only your team or organization, without Figma review.

### 4. Publish publicly

Public use requires a **public** app, which Figma reviews and must approve. Figma asks for a name, logo, description, the scopes and testing instructions for the reviewer. Read Figma's app review guidelines first, and expect to need a privacy policy and support contact. Changing a published app's configuration requires another review.

NEXTPRESS has no logo yet.

### 5. Ship

Only after approval, put the client ID and broker URL (both public) into `OFFICIAL` in `packages/figma-auth/src/oauth.ts`.

## To confirm against real Figma

- Sign-in end to end, including that `code_challenge_method=S256` is accepted (Figma's documentation names only `code_challenge`).
- The `X-Figma-Token` header for personal tokens.
- Branch URL parsing.
- Figma's rate limits: low for view-only seats.
