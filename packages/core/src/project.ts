import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_FILE, SLUG_PATTERN, parseConfig } from './config.js';

export interface ProjectOptions {
  root: string;
  name: string;
  /** Version range or file: path for the nextpress CLI. */
  cliDependency: string;
}

const escapeHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const page = (title: string, heading: string, text: string, href: string, label: string) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="stylesheet" href="css/style.css">
</head>
<body>
  <main>
    <h1>${heading}</h1>
    <p>${text}</p>
    <a href="${href}">${label}</a>
  </main>
</body>
</html>
`;

const STYLE = `body {
  margin: 0;
  background: #f7f7f4;
  color: #0e1116;
  font: 1rem/1.6 Inter, system-ui, sans-serif;
}
main {
  max-width: 40rem;
  margin: 0 auto;
  padding: 6rem 1.5rem;
}
a {
  color: #2456d6;
}
`;

export async function createProject({ root, name, cliDependency }: ProjectOptions): Promise<void> {
  const slug = path.basename(root);
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error(`"${slug}" is not a valid project name: use lowercase letters, numbers and hyphens`);
  }
  await mkdir(root, { recursive: true });
  if ((await readdir(root)).length) throw new Error(`${root} is not empty`);

  const config = parseConfig({ name, slug, frontPage: 'index', description: `${name}, built with NEXTPRESS.` });
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const title = escapeHtml(config.name);

  const files: Record<string, string> = {
    [CONFIG_FILE]: json(config),
    'package.json': json({
      name: slug,
      version: '0.1.0',
      private: true,
      scripts: { 'wp:dev': 'nextpress dev', 'wp:build': 'nextpress build', 'wp:validate': 'nextpress validate' },
      devDependencies: { nextpress: cliDependency },
    }),
    '.gitignore': 'node_modules/\ndist/\nsrc/generated-plugin/\npreview/\n.env\n',
    'README.md': `# ${config.name}

Built with NEXTPRESS.

\`\`\`bash
npx nextpress analyze --review  # choose what is editable
npm run wp:dev     # preview in a local WordPress (Playground)
npm run wp:build   # dist/${slug}.zip
\`\`\`

- \`design/\`: your HTML, CSS, JavaScript and assets. Each top-level .html file becomes a page.
- \`nextpress.config.json\`: plugin name, version and front page.
- \`src/generated-plugin/\`, \`preview/\`, \`dist/\`: managed by NEXTPRESS.
`,
    'design/index.html': page('Home', title, 'Edit design/index.html to start.', 'about.html', 'About'),
    'design/about.html': page('About', `About ${title}`, 'Each .html file in design/ becomes a page.', 'index.html', 'Home'),
    'design/css/style.css': STYLE,
    'design/js/.gitkeep': '',
    'design/assets/.gitkeep': '',
    'figma/.gitkeep': '',
    'config/content-schema.json': json({ version: 1, pages: [] }),
  };

  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
}
