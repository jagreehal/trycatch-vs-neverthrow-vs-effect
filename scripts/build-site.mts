// Builds the GitHub Pages site: each tracked .md becomes a page, and one page
// is generated from what awaitly-analyze and effect-analyze read in src/.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { Marked, type Tokens } from 'marked';
import { createHighlighter } from 'shiki';

const REPO = 'https://github.com/jagreehal/trycatch-vs-neverthrow-vs-effect';
const OUT = '_site';
const ONDINE = 'https://cdn.jsdelivr.net/npm/ondine-player@0.1.1/dist/ondine-player.auto.js';
const AUTOVIS = 'https://cdn.jsdelivr.net/npm/autovisualizer@0.10.0/public/embed/embed.js';
const GENERATED = 'from-the-source.md';

const run = (cmd: string, args: string[]) =>
  execFileSync('pnpm', ['exec', cmd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

// Analyzer JSON carries absolute paths; keep them repo-relative
const cwd = process.cwd() + '/';
const relativePaths = (json: string) => json.split(cwd).join('');

const statechart = (definition: unknown, caption: string) =>
  `<auto-visualizer caption="${caption}"><script type="application/json">${JSON.stringify(definition).replace(/</g, '\\u003c')}</script></auto-visualizer>`;

function generatedPage(): string {
  const awaitlyRailway = run('awaitly-analyze', ['src/workflow-version.test.ts', '--railway', '--no-types', '--no-output-adjacent'])
    .split('## Workflow: ')
    .find((block) => block.startsWith('createPayment'))!
    .replace(/^createPayment\s*/, '')
    .trim();
  const awaitlyMachine = (JSON.parse(relativePaths(run('awaitly-analyze', ['src/workflow-version.test.ts', '--format=xstate', '--no-output-adjacent']))) as Array<{ id: string }>)
    .find((m) => m.id === 'createPayment');
  const effect = (format: string) =>
    run('effect-analyze', ['src/effect-version.test.ts', '--program', 'createPaymentEffect', '--format', format, '--no-colocate', '-q']).trim();
  const effectMachine = (JSON.parse(relativePaths(effect('machine-json'))) as Array<{ id: string }>)
    .find((m) => m.id === 'createPaymentEffect');

  return `# Diagrams from the source

Each build runs both analyzers on the code in \`src/\` and draws what they report. Change a step in the source, and the next deploy redraws it. Click a diagram to step through it.

## Awaitly: \`createPayment\`

\`awaitly-analyze --railway\` on [workflow-version.test.ts](./src/workflow-version.test.ts):

\`\`\`mermaid
${awaitlyRailway}
\`\`\`

The same workflow as a state machine, from \`awaitly-analyze --format=xstate\`:

${statechart(awaitlyMachine, 'createPayment, read from src/workflow-version.test.ts')}

## Effect: \`createPaymentEffect\`

\`effect-analyze --format mermaid-railway\` on [effect-version.test.ts](./src/effect-version.test.ts):

\`\`\`mermaid
${effect('mermaid-railway')}
\`\`\`

Where each error enters the error channel, from \`--format mermaid-errors\`:

\`\`\`mermaid
${effect('mermaid-errors')}
\`\`\`

As a state machine, from \`--format machine-json\`:

${statechart(effectMachine, 'createPaymentEffect, read from src/effect-version.test.ts')}

More analyzer output, with notes: [static-analysis.md](./src/comparison/static-analysis.md).
`;
}

const sources = execFileSync('git', ['ls-files', '*.md'], { encoding: 'utf8' })
  .trim()
  .split('\n')
  .filter((file) => !file.startsWith('.changeset/'));
const markdown = new Map<string, string>();
for (const file of sources) markdown.set(file, await readFile(file, 'utf8'));
markdown.set(GENERATED, generatedPage());

const outPath = (file: string) => (file === 'README.md' ? 'index.html' : file.replace(/\.md$/, '.html'));
const titleOf = (md: string, file: string) => /^# (.+)$/m.exec(md)?.[1].replace(/`/g, '') ?? file;

const highlighter = await createHighlighter({ themes: ['github-light-high-contrast'], langs: [] });
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const slug = (text: string) =>
  text.toLowerCase().replace(/<[^>]+>/g, '').replace(/&[a-z]+;|&#\d+;/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');

function linkTarget(page: string, href: string): string {
  if (/^([a-z]+:|#|\/\/)/i.test(href)) return href;
  const [path, hash] = href.split('#');
  const target = posix.normalize(posix.join(posix.dirname(page), path));
  const anchor = hash ? '#' + hash : '';
  if (markdown.has(target)) return posix.relative(posix.dirname(outPath(page)), outPath(target)) + anchor || outPath(target);
  return `${REPO}/${posix.extname(target) ? 'blob' : 'tree'}/main/${target}${anchor}`;
}

async function render(page: string, md: string): Promise<string> {
  const langs = new Set([...md.matchAll(/^```(\w+)/gm)].map((m) => m[1]).filter((l) => l !== 'mermaid'));
  for (const lang of langs) await highlighter.loadLanguage(lang as never).catch(() => undefined);
  const loaded = new Set(highlighter.getLoadedLanguages());
  const seen = new Map<string, number>();
  const marked = new Marked({
    gfm: true,
    walkTokens(token) {
      if (token.type === 'link') (token as Tokens.Link).href = linkTarget(page, (token as Tokens.Link).href);
    },
    renderer: {
      code({ text, lang }) {
        if (lang === 'mermaid') return `<pre><code class="language-mermaid">${escapeHtml(text)}</code></pre>\n`;
        return highlighter.codeToHtml(text, { lang: lang && loaded.has(lang) ? lang : 'text', theme: 'github-light-high-contrast' });
      },
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        const base = slug(html);
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        const id = count ? `${base}-${count}` : base;
        return `<h${depth} id="${id}"><a href="#${id}">${html}</a></h${depth}>\n`;
      },
    },
  });
  return marked.parse(md) as string;
}

const groups: Array<[string, (file: string) => boolean]> = [
  ['Guide', (f) => !f.includes('/')],
  ['Comparisons', (f) => f.startsWith('src/comparison/')],
  ['Awaitly integrations', (f) => f.startsWith('src/integrations/')],
];
const order = (f: string) => (f === 'README.md' ? 0 : f === GENERATED ? 1 : 2);
const files = [...markdown.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b));

function nav(page: string): string {
  const here = posix.dirname(outPath(page));
  return groups
    .map(([name, test]) => {
      const items = files
        .filter(test)
        .map((f) => {
          const href = posix.relative(here, outPath(f)) || outPath(f);
          return `<li><a href="${href}"${f === page ? ' aria-current="page"' : ''}>${escapeHtml(titleOf(markdown.get(f)!, f))}</a></li>`;
        })
        .join('');
      return `<h2>${name}</h2><ul>${items}</ul>`;
    })
    .join('');
}

const css = await readFile('scripts/site.css', 'utf8');
await rm(OUT, { recursive: true, force: true });
for (const file of files) {
  const md = markdown.get(file)!;
  const out = posix.join(OUT, outPath(file));
  const usesStatechart = md.includes('<auto-visualizer');
  const body = await render(file, md);
  await mkdir(posix.dirname(out), { recursive: true });
  await writeFile(out, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(titleOf(md, file))}</title>
<style>${css}</style>
<script src="${ONDINE}" defer></script>
${usesStatechart ? `<script type="module" src="${AUTOVIS}"></script>` : ''}
</head>
<body>
<nav><a class="home" href="${posix.relative(posix.dirname(outPath(file)), 'index.html') || 'index.html'}">Error handling in TypeScript</a>${nav(file)}<p><a href="${REPO}">Source on GitHub</a></p></nav>
<main>${body}<p class="edit"><a href="${file === GENERATED ? REPO + '/blob/main/scripts/build-site.mts' : `${REPO}/blob/main/${file}`}">${file === GENERATED ? 'Generated by scripts/build-site.mts' : 'Edit this page'}</a></p></main>
</body>
</html>
`);
}
console.log(`Built ${files.length} pages into ${OUT}/`);
