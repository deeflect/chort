import { expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { movedAnchor } from '../src/core/code/anchors.ts';
import { comments } from '../src/core/code/comments.ts';
import { digest } from '../src/core/code/source.ts';

const page = ['export function Page() {', '  return <main>', '    <p className="lead">One</p>', '    <p>Two</p>', '    <button>Save</button>', '  </main>;', '}'].join('\n');
const at = (line: number, column: number) => `boards/p.tsx:${line}:${column}`;
const to = (after: string, source: string) => movedAnchor(page, after, source);

it('follows a tag through the edits agents make', () => {
  expect(to('// note\n' + page, at(5, 5))).toBe(at(6, 5));
  expect(to(page.replace('    <p>Two', '    <hr />\n    <p>Two'), at(4, 5))).toBe(at(5, 5));
  expect(to(page.replace('>One<', '>Uno<'), at(3, 5))).toBe(at(3, 5)); // its own line changed
  expect(to(page.replace('    <p className="lead">One</p>\n    <p>Two</p>', '    <div>\n      <p className="lead">One</p>\n      <p>Two</p>\n    </div>'), at(4, 5))).toBe(at(5, 7)); // wrapped and indented
  expect(to(page.replace('    <p className="lead">One</p>\n', '    <h1>New</h1>\n    <p className="lead big">First</p>\n'), at(3, 5))).toBe(at(4, 5));
  expect(to(page.replace('    <button>Save</button>\n', ''), at(5, 5))).toBeNull();
  expect(to(page.replace('<button>', '<buttonBar>'), at(5, 5))).toBeNull();
  expect(movedAnchor('<a/><b/>', '<i/><a/><b/>', 'x.astro:1:5')).toBe('x.astro:1:9');
  const pair = '<p>A</p><p>B</p>', second = 'x.astro:1:9';
  expect(movedAnchor(pair, '<p>B</p>', second)).toBe('x.astro:1:1'); // its neighbour went
  expect(movedAnchor(pair, '<p>A</p>', second)).toBeNull(); // it went, not its neighbour
  expect(movedAnchor(pair, '<p>A</p><p>C</p>', second)).toBe(second);
});

it('keeps saved comments on their elements, across a removal that is undone', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'chort-anchors-')));
  const file = join(dir, 'p.tsx'), read = () => readFile(file, 'utf8');
  const list = async () => (await comments(dir, 'comments', {}, read) as { source: string; sourceHash: string }[])[0];
  try {
    await writeFile(file, page);
    await comments(dir, 'comment', { boardId: 'p', source: at(5, 5), sourceHash: digest(page), text: 'Bigger' }, read);
    expect(await list()).toMatchObject({ source: at(5, 5) });
    await writeFile(file, '// note\n' + page);
    expect(await list()).toMatchObject({ source: at(6, 5), sourceHash: digest('// note\n' + page) });
    expect(JSON.parse(await readFile(join(dir, 'comments.json'), 'utf8'))[0].source).toBe(at(6, 5));
    await writeFile(file, page.replace('    <button>Save</button>\n', ''));
    expect(await list()).toMatchObject({ source: at(6, 5) });
    await writeFile(file, '\n\n' + page);
    expect(await list()).toMatchObject({ source: at(7, 5) });
    expect(await readdir(join(dir, '.cache/comment-source'))).toEqual([digest('\n\n' + page)]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
