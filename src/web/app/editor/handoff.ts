import { Code2 } from 'lucide-react';
import type { CodeMethods, Implementation, PromoteMode, PromotePlan } from '../../../shared/code.ts';
import type { Doc, FileInfo } from '../../../shared/types.ts';
import type { MenuItem } from '../ui/Menu.tsx';

export function defaultKind(nodes: { parent: string; component?: true; source?: string }[], pages: Record<string, unknown>): PromoteMode {
  if (nodes.some(node => node.component || node.source)) return 'component';
  return nodes.every(node => Object.hasOwn(pages, node.parent)) ? 'board' : 'element';
}

export type HandoffIntent = 'implement' | 'suggest' | 'open';
// Each Code choice opens its own dialog: the menu label is its title, the verb its confirm button.
export const CODE_ACTION: Record<HandoffIntent, { title: string; verb: string }> = {
  implement: { title: 'Create from draft', verb: 'Create files' },
  suggest: { title: 'Comment on existing screen', verb: 'Post comment' },
  open: { title: 'Open implementation', verb: 'Open' },
};

const EVERYWHERE = { suggest: true, open: true };
export const handoffItems = (pick: (intent: HandoffIntent) => void, reach = EVERYWHERE): MenuItem[] => [
    { label: `${CODE_ACTION.implement.title}…`, onSelect: () => pick('implement') },
    { label: `${CODE_ACTION.suggest.title}…`, disabled: !reach.suggest, onSelect: () => pick('suggest') },
    { label: CODE_ACTION.open.title, disabled: !reach.open, onSelect: () => pick('open') },
  ];

export const handoffMenu = (pick: (intent: HandoffIntent) => void, disabled = false, reach = EVERYWHERE): MenuItem => ({
  label: 'Code', icon: Code2, disabled, submenu: handoffItems(pick, reach),
});

const draftProjects = (files: FileInfo[], file: string) => {
  const legacy = files.find(item => item.file === file)?.legacyFile;
  return files.filter(item => item.kind === 'code' && !item.archived && item.draftFile && (item.draftFile === file || item.draftFile === legacy));
};
// The layer itself or its closest parent that a Code project already implements.
export function implementedLayer(files: FileInfo[], file: string, doc: Doc, id: string): string | undefined {
  const origins = new Set(draftProjects(files, file).flatMap(item => item.projectIndex?.origins ?? []));
  let node = doc.nodes[id];
  while (node && !origins.has(node.id)) node = doc.nodes[node.parent];
  return node?.id;
}
// Which Code choices lead somewhere, so a menu never opens a dialog with nothing in it. implemented: a layer menu's implementedLayer hits.
// A project drawn from several files has no index; it may hold this draft, so Open stays on.
export function handoffReach(files: FileInfo[], file: string, implemented?: string[]) {
  const projects = files.filter(item => item.kind === 'code' && !item.archived);
  const known = implemented ?? draftProjects(files, file).flatMap(item => item.projectIndex?.origins ?? []);
  return { suggest: projects.length > 0, open: known.length > 0 || projects.some(item => !item.projectIndex) };
}

let exploration: { file: string; nodeId: string } | undefined;
export function openExploration(file: string, nodeId: string, open: (file: string) => void) {
  exploration = { file, nodeId };
  open(file);
}
export function takeExploration(file: string) {
  if (exploration?.file !== file) return;
  const { nodeId } = exploration;
  exploration = undefined;
  return nodeId;
}

type Target = Pick<Implementation, 'id' | 'kind'> | { id: string; kind: 'flow' | 'system' };
const wanted = new Map<string, Target>();
export function openImplementation(item: Target & { file: string }, open: (file: string) => void) {
  wanted.set(item.file, { id: item.id, kind: item.kind });
  open(item.file);
}
export function takeImplementation(file: string) {
  const target = wanted.get(file);
  wanted.delete(file);
  return target;
}

export type HandoffChoice = {
  framework?: 'astro' | 'react'; sourceFile: string; picked: string[]; intent: HandoffIntent; dest: 'new' | 'existing';
  name: string; targetFile: string; mode: PromoteMode; targetBoardId: string; includeTokens: boolean;
};

// The one request both the preview and the write send. Null until a draft and a destination are chosen:
// a handoff never falls back to every board on the first page, and opening sends nothing.
export function promoteRequest(choice: HandoffChoice): CodeMethods['code/promote-preview']['params'] | null {
  if (!choice.picked.length || choice.intent === 'open') return null;
  const base = { sourceFile: choice.sourceFile, nodeIds: choice.picked };
  if (choice.intent === 'suggest') {
    return choice.targetFile && choice.targetBoardId ? { ...base, target: { file: choice.targetFile, mode: 'pin', targetBoardId: choice.targetBoardId } } : null;
  }
  if (choice.dest === 'new') return choice.name.trim() ? { ...base, name: choice.name.trim(), ...(choice.framework === 'astro' && { framework: 'astro' as const }), includeTokens: choice.framework === 'astro' || choice.includeTokens } : null;
  return choice.targetFile ? { ...base, target: { file: choice.targetFile, mode: choice.mode === 'pin' ? 'board' : choice.mode }, includeTokens: choice.includeTokens } : null;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
export const projectName = (file: string) => file.split('/').pop()!.replace(/\.chort-code$/, '');

// Where a planned file lands, in the words of the file disclosure. Every real path stays in its group.
const GROUPS = ['Source', 'Assets', 'Fonts', 'Draft reference', 'Project settings'] as const;
const groupOf = (path: string): typeof GROUPS[number] =>
  path.startsWith('.chort-port/') ? 'Draft reference' : path.startsWith('public/assets/') ? 'Assets'
  : /(^|\/)fonts\//.test(path) ? 'Fonts' : path.includes('/') ? 'Source' : 'Project settings';

// A plan in the words the preview shows: grouped real paths, how many are new or edited, and what stays untouched.
export function describePlan(plan: PromotePlan) {
  const pin = plan.mode === 'pin', { linked, created, file, root } = plan.destination, project = projectName(file);
  const groups: { label: typeof GROUPS[number]; where: 'repo' | 'project'; files: { path: string; change: 'create' | 'modify' }[] }[] = [];
  for (const { path, where, change } of plan.files) {
    const label = groupOf(path);
    let group = groups.find(item => item.label === label && item.where === where);
    if (!group) groups.push(group = { label, where, files: [] });
    group.files.push({ path, change });
  }
  // Checkout writes first: they are the ones that touch someone's own source.
  groups.sort((a, b) => Number(a.where === 'project') - Number(b.where === 'project') || GROUPS.indexOf(a.label) - GROUPS.indexOf(b.label));
  const fresh = plan.files.filter(item => item.change === 'create').length, edited = plan.files.length - fresh;
  const size = (item: PromotePlan['items'][number]) => item.width && item.height ? `${Math.round(item.width)} × ${Math.round(item.height)}` : '';

  const at = (state: PromotePlan['assets'][number]['state']) => plan.assets.filter(asset => asset.state === state).length;
  const assets = [
    at('copy') && `${count(at('copy'), 'file')} copied to public/assets`,
    at('exists') && `${count(at('exists'), 'file')} already in public/assets`,
    at('packet') && `${count(at('packet'), 'file')} kept with the reference, outside ${linked ? 'the checkout' : 'the app source'}`,
  ].filter(Boolean).join(', ') || 'No images or media';

  const { policy, added } = plan.tokens, tokenCount = count(plan.tokens.count, 'token');
  const tokens = !plan.tokens.count && policy !== 'none' ? 'This draft has no tokens'
    : policy === 'astro' ? `Adds ${added} of ${tokenCount} as CSS variables. Existing values stay in use.`
    : policy === 'merge' ? (added ? `Adds ${added} of ${tokenCount} to tokens.css` : `tokens.css already defines all ${tokenCount}`)
    : policy === 'packet' ? `${pin ? 'Nothing is merged' : 'The checkout keeps its own tokens'}. ${tokenCount} saved with the reference`
    : 'Tokens are not transferred';

  const repoFiles = plan.files.filter(item => item.where === 'repo').length;
  return {
    draft: `${plan.items.map(item => [item.name, size(item)].filter(Boolean).join(' · ')).join(', ')} · rev ${plan.source.rev}`,
    detail: [plan.items.length > 1 ? count(plan.items.length, 'layer') : size(plan.items[0]), `rev ${plan.source.rev}`].filter(Boolean).join(' · '),
    changes: [fresh && count(fresh, 'new file'), edited && count(edited, 'edited file')].filter(Boolean).join(', ') || 'No files',
    destination: pin
      ? `Comment on ${[...new Set(plan.items.map(item => item.board?.name))].join(', ')} in ${project}`
      : `${created ? 'New project ' : ''}${project}${linked ? ', linked checkout' : ''}`,
    // A suggestion lands in Chort's own project, so no source path is shown for it.
    paths: pin ? [] : [root, ...plan.items.map(item => item.module!)],
    checkout: linked ? (repoFiles ? `${count(repoFiles, 'file')} written to the linked checkout` : 'The linked checkout is not changed') : undefined,
    groups, assets, tokens,
  };
}
