import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editProp, readCallProps } from '../src/core/code/props.ts';
import { digest, jsx, walk } from '../src/core/code/source.ts';
import type { Manifest, PropValue } from '../src/shared/code.ts';

const manifest: Manifest = {
  version: 1, boards: [],
  system: { components: [{ id: 'card', name: 'Card', module: 'Card.tsx', export: 'Card' }] },
};
const base = `export type Step = -1 | 0.25 | 2;
export interface Common {
  title: string; count?: number; step?: Step; excluded?: boolean;
  style?: { palette: { accent: string; shade?: Step }; accent?: string };
  tags?: readonly string[]; steps?: Array<Step>; states?: ReadonlyArray<boolean>;
  onClick?: () => void; data?: unknown;
}`;
const component = `import type { Options as Props } from './types';
export const Card = memo((props: Props) => <div />);`;
const board = (attrs: string) => `import { Card } from './Card';
export const Board = () => <Card ${attrs} />;
`;
const source = 'Board.tsx:2:28';
const original = board(`title="A &amp; B" count={-1.5} step={0.25}
  style={{ palette: { accent: 'old', shade: -1 }, accent: 'other' }}
  tags={['a', /* keep */ "b"]} steps={[-1, 2]} states={[true, false]}`);
let workspace: string, root: string, path: string;
beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'chort-prop-literals-')));
  root = join(workspace, 'project');
  path = join(root, 'Board.tsx');
  await mkdir(root);
  await writeFile(join(root, 'base.ts'), base);
  await writeFile(join(root, 'types.ts'), `import type { Common as Base } from './base.js';
    type Visible = Pick<Base, 'title' | 'count' | 'step'>;
    export type Options = Visible & Omit<Base, 'excluded' | 'title' | 'count' | 'step'> & { flag?: boolean };`);
  await writeFile(join(root, 'Card.tsx'), component);
  await writeFile(path, original);
});
afterEach(() => rm(workspace, { recursive: true, force: true }));

async function props(code: string) {
  const result = await readCallProps(root, manifest, source, digest(code));
  if (result.conflict) throw Error(result.reason);
  return Object.fromEntries(result.props.map(p => [p.name, p]));
}
const edit = (code: string, name: string, value?: PropValue) =>
  editProp(root, manifest, source, { name, hash: digest(code), instances: 1, value, reset: value === undefined });

it('resolves imported utility types, changes only the requested literal and undoes every edit byte for byte', async () => {
  expect(await props(original)).toMatchObject({
    title: { kind: 'string', value: 'A & B' }, count: { kind: 'number', value: -1.5, optional: true },
    step: { kind: 'enum', options: [-1, 0.25, 2], value: 0.25 },
    'style.palette.accent': { kind: 'string', value: 'old' }, 'style.palette.shade': { value: -1, optional: true },
    tags: { kind: 'array', item: { kind: 'string' }, value: ['a', 'b'] },
    steps: { item: { kind: 'enum', options: [-1, 0.25, 2] } }, states: { item: { kind: 'boolean' } },
    onClick: { blocked: 'unsupported' }, data: { blocked: 'unsupported' },
  });
  expect((await props(original)).excluded).toBeUndefined();
  const steps: [string, PropValue | undefined, string, string][] = [
    ['count', -3.75, 'count={-1.5}', 'count={-3.75}'],
    ['step', 2, 'step={0.25}', 'step={2}'],
    ['style.palette.accent', 'new', "accent: 'old'", "accent: 'new'"],
    ['style.palette.shade', undefined, ' shade: -1', ''],
    ['style.palette.shade', 0.25, "accent: 'new',", "accent: 'new', shade: 0.25"],
    ['tags', ['a', 'b"c'], '"b"', JSON.stringify('b"c')],
    ['steps', [2, 0.25, -1], '[-1, 2]', '[2, 0.25, -1]'],
    ['states', [], '[true, false]', '[]'],
    ['flag', true, ' />', ' flag />'],
    ['flag', undefined, ' flag />', ' />'],
    ['count', undefined, ' count={-3.75}', ''],
    ['step', undefined, ' step={2}', ''],
  ];
  const history: { hash: string; revert: string; previous: string }[] = [];
  let code = original;
  for (const [name, value, from, to] of steps) {
    const result = await edit(code, name, value);
    if (result.conflict || !result.revert) throw Error('Expected an edit of ' + name);
    history.push({ hash: result.hash, revert: result.revert, previous: code });
    code = code.replace(from, to);
    expect(await readFile(path, 'utf8')).toBe(code);
    expect((await props(code))[name].value).toEqual(value);
  }
  for (const { hash, revert, previous } of history.reverse()) {
    expect(await editProp(root, manifest, source, { hash, revert })).toMatchObject({ conflict: false, hash: digest(previous) });
    expect(await readFile(path, 'utf8')).toBe(previous);
  }
});

it('escapes JSX and JavaScript without creating attributes, expressions or siblings, and rejects forged undo', async () => {
  const title = '"\' onClick={evil()} />{evil()}<Card title="&quot;\\\n`\u2028\u2029😃';
  const result = await edit(original, 'title', title);
  if (result.conflict || !result.revert) throw Error('Expected edit');
  const code = await readFile(path, 'utf8');
  expect((await props(code)).title.value).toEqual(title);
  const { ts, ast } = jsx('Board.tsx', code);
  const attrs: string[] = [];
  walk(ast, node => {
    if (ts.isJsxAttribute(node)) attrs.push(node.name.getText());
    expect(ts.isCallExpression(node)).toBe(false);
  });
  expect(attrs).toEqual(['title', 'count', 'step', 'style', 'tags', 'steps', 'states']);
  expect(await editProp(root, manifest, source, { hash: result.hash, revert: '<Card title={evil()} />' })).toEqual({ conflict: true, reason: 'stale' });
  expect(await readFile(path, 'utf8')).toBe(code);
  await writeFile(path, code + '// external edit');
  expect(await editProp(root, manifest, source, { hash: result.hash, revert: result.revert })).toEqual({ conflict: true, reason: 'stale' });
  expect(await readFile(path, 'utf8')).toBe(code + '// external edit');
});

it('refuses mismatched values, required removal, unknown keys, unsafe arrays and aliases outside the project', async () => {
  for (const [name, value] of [
    ['step', '2'], ['step', 3], ['count', NaN], ['count', Infinity], ['count', '1.2'],
    ['title', undefined], ['data', true], ['onClick', 'evil()'], ['excluded', true],
    ['style.palette.accent', undefined], ['style.palette.new', 1], ['style.__proto__', 'evil'],
    ['steps', [1]], ['states', [true, 1]], ['tags', Array(65).fill('a')],
  ] as [string, PropValue | undefined][]) await expect(edit(original, name, value)).rejects.toThrow('Unsupported prop value');
  expect(await readFile(path, 'utf8')).toBe(original);
  await writeFile(join(workspace, 'private.ts'), 'export interface Options { title: string }');
  await symlink(join(workspace, 'private.ts'), join(root, 'linked.ts'));
  for (const spec of ['./linked', '../private', './cycle']) {
    await writeFile(join(root, 'cycle.ts'), "export type { Options } from './cycle';");
    await writeFile(join(root, 'Card.tsx'), component.replace('./types', spec));
    expect((await props(original)).title.blocked).toBe('unsupported');
    await expect(edit(original, 'title', 'new')).rejects.toThrow('Unsupported prop value');
  }
  expect(await readFile(path, 'utf8')).toBe(original);
});

it('locks computed values and ambiguous object shapes, including removal and arrays containing holes', async () => {
  for (const [attrs, name, blocked] of [
    ['title={getTitle()}', 'title', 'computed'], ['count={n + 1}', 'count', 'computed'],
    ['tags={["a", ...rest]}', 'tags', 'computed'], ['tags={["a",, "b"]}', 'tags', 'computed'],
    ['tags={[fn()]}', 'tags', 'computed'], ['tags={items}', 'tags', 'computed'],
    ['style={{ ...rest, accent: "a" }}', 'style', 'ambiguous'], ['style={{ [key]: "a" }}', 'style', 'ambiguous'],
    ['style={{ accent: "a", accent: "b" }}', 'style', 'ambiguous'],
    ['style={{ accent: color }}', 'style.accent', 'computed'], ['style={options}', 'style', 'computed'],
  ]) {
    const code = board(attrs);
    await writeFile(path, code);
    expect((await props(code))[name].blocked).toBe(blocked);
    expect(await edit(code, name)).toEqual({ conflict: true, reason: blocked });
    expect(await readFile(path, 'utf8')).toBe(code);
  }
});

it('treats even a module-level mapping callback as repeated when the preview reports a single item', async () => {
  const code = board('title="Shared"').replace('() => <Card title="Shared" />', 'rows.map(x => <Card title="Shared" />)');
  const at = 'Board.tsx:2:' + (code.split('\n')[1].indexOf('<Card') + 1);
  await writeFile(path, code);
  expect(await readCallProps(root, manifest, at, digest(code))).toMatchObject({ repeated: true });
  expect(await editProp(root, manifest, at, { hash: digest(code), name: 'title', value: 'Changed', instances: 1 })).toEqual({ conflict: true, reason: 'repeated' });
  expect(await readFile(path, 'utf8')).toBe(code);
});
