# NEXTPRESS

**The Next Way to Build WordPress.**

An open-source framework that turns HTML/CSS/JS designs into installable WordPress plugins.

> Early development. Not published to npm yet: do not run `npx create-nextpress` from the public registry.

## Try it from this repository

Requires Node.js 22.12 or newer.

```bash
npm install
npm run build
node packages/create-nextpress/dist/index.js ../my-website

cd ../my-website
npm run wp:dev     # local WordPress preview (needs internet on first run)
npm run wp:build   # dist/my-website.zip
```

## Commands

| Command | Purpose |
| --- | --- |
| `nextpress analyze [--review]` | Detect sections and assets into `config/content-schema.json` |
| `nextpress validate` | Check the project and generated plugin without changing files |
| `nextpress build` | Generate the plugin and ZIP |
| `nextpress dev [--port n] [--reset]` | Preview in WordPress Playground; rebuilds and reloads on change |
| `nextpress config` | Show the configuration |
| `nextpress config set <key> <value>` | Change name, version, description, author or frontPage |
| `nextpress doctor` | Check the machine and project |
| `nextpress --help`, `--version` | Help and version |

## Packages

`core` (config, scaffolding, checks), `schema` (shared JSON Schema), `parser-html` (analysis), `generator` (plugin source), `packager` (ZIP), `preview` (Playground), `cli`, `create-nextpress`.

## Development

```bash
npm test
```

On Windows, run tests from a path with an uppercase drive letter (`C:\`); Vitest fails with `c:\`.

See [ROADMAP.md](ROADMAP.md).

## Editable content

Run `nextpress analyze` (add `--review` to change recommendations), then build.

- **Editable** header and footer content appears under a menu named after your plugin. Other editable content appears on the page's edit screen.
- **Dynamic** repeating blocks become records with their own admin menu, filled from the design once.
- An empty field shows the design's original content.
- A project that was never analyzed builds fully static.

## Preview

`wp:dev` keeps the preview's database and uploads in `preview/`, so admin edits survive restarts. `npx nextpress dev --reset` starts over. This content stays on your machine and is not part of the ZIP.

## Keeping saved content when the design changes

Each editable value is stored under a key that is saved in `config/content-schema.json`. **Commit that file:** without it, keys cannot be matched after the design changes.

Builds recognise content after it moves or is reordered. When a match is uncertain the content is treated as new, and the old saved value is kept in WordPress but not shown. Read the build warnings.

Name content yourself to make it unambiguous, including after a full rewrite:

```html
<h1 data-np="hero-title">Design that ships</h1>
```

`data-np` works on fields, sections and the container of a repeating block. Names must be unique on a page.

## Figma

Design conversion from Figma is not available yet. Sign-in is built but not yet production-ready: see [docs/figma-oauth.md](docs/figma-oauth.md).
