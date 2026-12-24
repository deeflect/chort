import type { Doc, Node, Style } from '../shared/types.ts';
import type { NewNode, Operation } from '../shared/ops.ts';
import { shownState, stateStyles } from '../shared/states.ts';
import { cloneShader } from '../shared/shader.ts';
import { cloneMotion } from '../shared/motion.ts';
import { emptyDoc } from './doc/migrate.ts';
import { applyOperation } from './doc/ops.ts';
import { childrenIndex, compareOrder } from './doc/order.ts';

export const TEMPLATE_IDS = ['blank', 'landing', 'dashboard', 'mobile'] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export type ImportFromDocOptions = {
  tokens?: boolean;
  components?: boolean;
  overwriteTokens?: boolean;
};

export type ImportFromDocResult = {
  operations: Operation[];
  tokensImported: number;
  tokensSkipped: number;
  componentsImported: number;
};

const LANDING_TOKENS: Record<string, string> = {
  '--color-bg': '#FAFAFA',
  '--color-surface': '#FFFFFF',
  '--color-line': '#E5E7EB',
  '--color-text': '#111827',
  '--color-muted': '#6B7280',
  '--color-accent': '#18181B',
  '--radius-md': '10px',
  '--space-4': '16px',
  '--space-6': '24px',
  '--space-8': '32px',
};

const DASHBOARD_TOKENS: Record<string, string> = {
  '--color-bg': '#F8FAFC',
  '--color-surface': '#FFFFFF',
  '--color-line': '#E2E8F0',
  '--color-text': '#0F172A',
  '--color-muted': '#64748B',
  '--color-accent': '#2563EB',
  '--radius-md': '8px',
  '--space-4': '16px',
  '--space-6': '24px',
};

const MOBILE_TOKENS: Record<string, string> = {
  '--color-bg': '#FFFFFF',
  '--color-surface': '#F4F4F5',
  '--color-line': '#E4E4E7',
  '--color-text': '#09090B',
  '--color-muted': '#71717A',
  '--color-accent': '#18181B',
  '--radius-md': '12px',
  '--space-4': '16px',
  '--space-6': '24px',
};

const tokenMetaFor = (tokens: Record<string, string>): Record<string, { type: string }> =>
  Object.fromEntries(
    Object.keys(tokens).map(name => [
      name,
      { type: name.startsWith('--color-') ? 'color' : name.startsWith('--radius-') ? 'radius' : 'spacing' },
    ]),
  );

function buildDoc(
  pageName: string,
  tokens?: Record<string, string>,
  boards?: NewNode[],
): Doc {
  const doc = emptyDoc();
  applyOperation(doc, { name: 'addPage', args: { name: pageName, background: '#0A0A0A' } });
  const pageId = Object.keys(doc.pages)[0];
  if (tokens && Object.keys(tokens).length) {
    applyOperation(doc, { name: 'setTokens', args: { set: tokens, meta: tokenMetaFor(tokens) } });
  }
  if (boards?.length) {
    applyOperation(doc, { name: 'insertNodes', args: { parent: pageId, nodes: boards } });
  }
  return doc;
}

export function createTemplateDoc(template: TemplateId): Doc {
  switch (template) {
    case 'blank':
      return buildDoc('Page 1');

    case 'landing':
      return buildDoc('Landing', LANDING_TOKENS, [
        {
          type: 'frame',
          name: 'Desktop Landing',
          styles: [
            ['position', 'absolute'], ['left', '0px'], ['top', '0px'],
            ['width', '1440px'], ['min-height', '900px'],
            ['display', 'flex'], ['flex-direction', 'column'],
            ['background', 'var(--color-bg)'], ['color', 'var(--color-text)'],
            ['font-family', 'Inter, sans-serif'],
          ],
          children: [
            {
              type: 'frame',
              name: 'Header',
              styles: [
                ['display', 'flex'], ['align-items', 'center'], ['justify-content', 'space-between'],
                ['padding', 'var(--space-4) var(--space-8)'],
                ['border-bottom', '1px solid var(--color-line)'],
                ['background', 'var(--color-surface)'],
              ],
              children: [
                { type: 'text', name: 'Brand', styles: [['font-size', '16px'], ['font-weight', '600']], text: 'Brand' },
                {
                  type: 'frame',
                  name: 'Header CTA',
                  styles: [
                    ['padding', '8px 16px'], ['border-radius', 'var(--radius-md)'],
                    ['background', 'var(--color-accent)'], ['color', '#FFFFFF'],
                  ],
                  children: [
                    { type: 'text', name: 'CTA Label', styles: [['font-size', '14px'], ['font-weight', '500']], text: 'Get started' },
                  ],
                },
              ],
            },
            {
              type: 'frame',
              name: 'Hero',
              styles: [
                ['flex', '1'], ['display', 'flex'], ['flex-direction', 'column'],
                ['align-items', 'center'], ['justify-content', 'center'],
                ['gap', 'var(--space-6)'], ['padding', '96px var(--space-8)'],
              ],
              children: [
                {
                  type: 'text',
                  name: 'Headline',
                  styles: [['font-size', '56px'], ['font-weight', '600'], ['line-height', '1.1'], ['letter-spacing', '-0.03em'], ['text-align', 'center']],
                  text: 'Clear value proposition',
                },
                {
                  type: 'text',
                  name: 'Subcopy',
                  styles: [['font-size', '18px'], ['line-height', '1.6'], ['color', 'var(--color-muted)'], ['max-width', '560px'], ['text-align', 'center']],
                  text: 'Supporting copy that explains what this product does in one direct sentence.',
                },
              ],
            },
          ],
        },
      ]);

    case 'dashboard':
      return buildDoc('App', DASHBOARD_TOKENS, [
        {
          type: 'frame',
          name: 'Dashboard',
          styles: [
            ['position', 'absolute'], ['left', '0px'], ['top', '0px'],
            ['width', '1440px'], ['height', '900px'],
            ['display', 'flex'], ['flex-direction', 'row'],
            ['background', 'var(--color-bg)'], ['color', 'var(--color-text)'],
            ['font-family', 'Inter, sans-serif'],
          ],
          children: [
            {
              type: 'frame',
              name: 'Sidebar',
              styles: [
                ['width', '240px'], ['flex-shrink', '0'],
                ['display', 'flex'], ['flex-direction', 'column'], ['gap', 'var(--space-4)'],
                ['padding', 'var(--space-6) var(--space-4)'],
                ['background', 'var(--color-surface)'],
                ['border-right', '1px solid var(--color-line)'],
              ],
              children: [
                { type: 'text', name: 'Workspace', styles: [['font-size', '15px'], ['font-weight', '600']], text: 'Workspace' },
                { type: 'text', name: 'Nav Overview', styles: [['font-size', '14px'], ['color', 'var(--color-accent)'], ['font-weight', '500']], text: 'Overview' },
                { type: 'text', name: 'Nav Activity', styles: [['font-size', '14px'], ['color', 'var(--color-muted)']], text: 'Activity' },
              ],
            },
            {
              type: 'frame',
              name: 'Main',
              styles: [
                ['flex', '1'], ['display', 'flex'], ['flex-direction', 'column'],
                ['gap', 'var(--space-6)'], ['padding', 'var(--space-6)'],
              ],
              children: [
                { type: 'text', name: 'Page Title', styles: [['font-size', '22px'], ['font-weight', '600']], text: 'Overview' },
                {
                  type: 'frame',
                  name: 'Content Surface',
                  styles: [
                    ['flex', '1'], ['padding', 'var(--space-6)'],
                    ['background', 'var(--color-surface)'],
                    ['border', '1px solid var(--color-line)'],
                    ['border-radius', 'var(--radius-md)'],
                  ],
                },
              ],
            },
          ],
        },
      ]);

    case 'mobile':
      return buildDoc('Mobile', MOBILE_TOKENS, [
        {
          type: 'frame',
          name: 'Home Screen',
          styles: [
            ['position', 'absolute'], ['left', '0px'], ['top', '0px'],
            ['width', '390px'], ['height', '844px'],
            ['display', 'flex'], ['flex-direction', 'column'],
            ['background', 'var(--color-bg)'], ['color', 'var(--color-text)'],
            ['font-family', 'Inter, sans-serif'],
          ],
          children: [
            {
              type: 'frame',
              name: 'Top Bar',
              styles: [
                ['display', 'flex'], ['align-items', 'center'], ['justify-content', 'space-between'],
                ['padding', '56px var(--space-4) var(--space-4)'],
                ['border-bottom', '1px solid var(--color-line)'],
              ],
              children: [
                { type: 'text', name: 'Screen Title', styles: [['font-size', '18px'], ['font-weight', '600']], text: 'Home' },
              ],
            },
            {
              type: 'frame',
              name: 'Body',
              styles: [
                ['flex', '1'], ['display', 'flex'], ['flex-direction', 'column'],
                ['gap', 'var(--space-4)'], ['padding', 'var(--space-4)'],
              ],
              children: [
                {
                  type: 'frame',
                  name: 'Primary Card',
                  styles: [
                    ['padding', 'var(--space-4)'],
                    ['background', 'var(--color-surface)'],
                    ['border-radius', 'var(--radius-md)'],
                  ],
                  children: [
                    { type: 'text', name: 'Card Title', styles: [['font-size', '15px'], ['font-weight', '500']], text: 'Summary' },
                  ],
                },
              ],
            },
          ],
        },
      ]);

    default:
      throw new Error(`Unknown template: ${String(template)}`);
  }
}

const pxValue = (node: Node, name: string, fallback: number): number => {
  const value = [...node.styles].reverse().find(([k]) => k === name)?.[1]?.trim();
  return value && /^-?\d*\.?\d+px$/.test(value) ? Number.parseFloat(value) : fallback;
};

function cloneStandaloneComponent(
  source: Doc,
  id: string,
  index: Map<string, Node[]>,
  isRoot: boolean,
  position?: { left: number; top: number },
): NewNode {
  const node = source.nodes[id];
  // Detach nested cross-file instance links by baking their shown state; keep the imported main's own states intact.
  const isLinkedDescendant = !isRoot && node.source !== undefined;
  const styles: Style[] = isLinkedDescendant
    ? stateStyles(node.styles, node.states, shownState(source.nodes, node.id)).map(p => [...p] as Style)
    : node.styles.map(p => [...p] as Style);

  const rootStyles: Style[] = position
    ? [
        ...styles.filter(([k]) => k !== 'position' && k !== 'left' && k !== 'top'),
        ['position', 'absolute'],
        ['left', `${position.left}px`],
        ['top', `${position.top}px`],
      ]
    : styles;

  const kids = [...(index.get(id) ?? [])].sort((a, b) => compareOrder(a.order, b.order));
  return {
    type: node.type,
    name: node.name,
    styles: rootStyles,
    ...(node.propertyName ? { propertyName: node.propertyName } : {}),
    ...(node.off?.length ? { off: node.off.map(p => [...p] as [string, string, number?]) } : {}),
    ...(node.tag !== undefined ? { tag: node.tag } : {}),
    ...(node.text !== undefined ? { text: node.text } : {}),
    ...(node.svg !== undefined ? { svg: node.svg } : {}),
    ...(node.src !== undefined ? { src: node.src } : {}),
    ...(node.alt !== undefined ? { alt: node.alt } : {}),
    ...(node.inputType !== undefined ? { inputType: node.inputType } : {}),
    ...(node.placeholder !== undefined ? { placeholder: node.placeholder } : {}),
    ...(node.video ? { video: { ...node.video } } : {}),
    ...(node.shader ? { shader: cloneShader(node.shader) } : {}),
    ...(node.motion ? { motion: cloneMotion(node.motion) } : {}),
    ...(node.exports ? { exports: node.exports.map(e => ({ ...e })) } : {}),
    ...(node.note ? { note: node.note } : {}),
    ...(node.theme !== undefined ? { theme: node.theme } : {}),
    ...(isRoot ? { component: true as const } : {}),
    ...(!isLinkedDescendant && node.states ? { states: structuredClone(node.states) } : {}),
    ...(kids.length ? { children: kids.map(child => cloneStandaloneComponent(source, child.id, index, false)) } : {}),
  };
}

export function importFromDoc(target: Doc, source: Doc, options: ImportFromDocOptions): ImportFromDocResult {
  const operations: Operation[] = [];
  let tokensImported = 0;
  let tokensSkipped = 0;
  let componentsImported = 0;

  if (options.tokens) {
    const set: Record<string, string> = {};
    const meta: Record<string, { type?: string; description?: string }> = {};
    for (const [name, value] of Object.entries(source.tokens)) {
      if (Object.hasOwn(target.tokens, name) && !options.overwriteTokens) {
        tokensSkipped++;
        continue;
      }
      set[name] = value;
      if (source.tokenMeta[name]) meta[name] = { ...source.tokenMeta[name] };
      tokensImported++;
    }
    const themes: Record<string, Record<string, string>> = {};
    for (const [theme, overrides] of Object.entries(source.themes ?? {})) {
      const existing = target.themes?.[theme];
      const merged: Record<string, string> = {};
      for (const [name, value] of Object.entries(overrides)) {
        if (!Object.hasOwn(target.tokens, name) && !Object.hasOwn(set, name)) continue;
        if (existing && Object.hasOwn(existing, name) && !options.overwriteTokens) continue;
        merged[name] = value;
      }
      if (Object.keys(merged).length) themes[theme] = merged;
    }
    if (tokensImported > 0 || Object.keys(themes).length > 0) {
      operations.push({
        name: 'setTokens',
        args: {
          ...(tokensImported > 0 ? { set } : {}),
          ...(Object.keys(meta).length ? { meta } : {}),
          ...(Object.keys(themes).length ? { themes } : {}),
        },
      });
    }
  }

  if (options.components) {
    const pages = Object.values(target.pages)
      .filter(p => !p.archive)
      .sort((a, b) => compareOrder(a.order, b.order));
    const targetPage = pages.find(p => p.name.trim().toLowerCase() === 'components') ?? pages[0];
    if (targetPage) {
      const sourceIndex = childrenIndex(source);
      const mains = Object.values(source.nodes)
        .filter(n => n.component === true && n.type === 'frame')
        .sort((a, b) => compareOrder(a.order, b.order) || (a.id < b.id ? -1 : 1));
      if (mains.length) {
        const targetIndex = childrenIndex(target);
        const existing = targetIndex.get(targetPage.id) ?? [];
        let left = existing.length
          ? Math.max(...existing.map(n => pxValue(n, 'left', 0) + pxValue(n, 'width', 320))) + 80
          : 0;
        const nodes: NewNode[] = [];
        for (const main of mains) {
          nodes.push(cloneStandaloneComponent(source, main.id, sourceIndex, true, { left, top: 0 }));
          left += pxValue(main, 'width', 320) + 80;
          componentsImported++;
        }
        operations.push({ name: 'insertNodes', args: { parent: targetPage.id, nodes } });
      }
    }
  }

  return { operations, tokensImported, tokensSkipped, componentsImported };
}
