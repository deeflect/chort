import { readFileSync } from 'node:fs';
import { parseCssTokens } from '../src/core/sync.ts';

function normalize(value: string, type?: string) {
  if (/^#[0-9a-f]+$/i.test(value)) return value.toLowerCase();
  // Quoting a generic family (e.g. "serif") changes its meaning.
  if (type === 'fontFamily' && !/^["'](?:serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-.*|math|emoji|fangsong|inherit|initial|revert|revert-layer|unset)["']$/i.test(value))
    return value.replace(/^(["'])([a-zA-Z][a-zA-Z0-9 -]*)\1$/, '$2');
  return value;
}

function check() {
  const [doc, css] = process.argv.slice(2);
  if (!doc || !css) throw Error('Usage: npm run check:tokens -- <board.chort/doc.json> <app.css>');
  const draft = JSON.parse(readFileSync(doc, 'utf8')).tokens;
  if (!draft || typeof draft !== 'object' || !Object.keys(draft).length) throw Error('No draft tokens');
  const { tokens, warnings } = parseCssTokens(readFileSync(css, 'utf8'), { baseOnly: true });
  if (!tokens.length) throw Error('No base tokens in CSS');
  const source = new Map(tokens.map(t => [t.name, t]));
  let missing = 0, changed = 0, matched = 0;
  for (const [name, value] of Object.entries(draft)) {
    if (!/^--[\w-]+$/.test(name) || typeof value !== 'string' || !value.trim()) throw Error('Invalid draft token');
    const token = source.get(name);
    if (!token) missing++;
    else if (normalize(value.trim(), token.type) !== normalize(token.value, token.type)) changed++;
    else { matched++; continue; }
    if (missing + changed <= 12) console.log((token ? 'changed ' : 'missing ') + name.slice(0, 120));
  }
  console.log({ matched, changed, missing, parseWarnings: warnings.length });
  return missing || changed ? 1 : 0;
}

try {
  process.exitCode = check();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Token check failed');
  process.exitCode = 2;
}
