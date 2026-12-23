import { sharedElements } from '../../../shared/project-nav.ts';
import type { CodeMethods, ControlSample, OutlineNode, SystemComponent, SystemElement, SystemUsage } from '../../../shared/code.ts';

type Project = CodeMethods['code/open']['result'];
export type Mount = CodeMethods['code/start']['result']['boards'][number];
export type Example = ControlSample & { name: string; source: string; instanceHint: number; mount: Mount };
export type Family = { id: string; name: string; examples: Example[] };

const names = { button: 'Button', field: 'Text field', badge: 'Badge', link: 'Link', disclosure: 'Disclosure' };
const order = ['Primary', 'Outline', 'Icon'];
export function variants(examples: Example[]) {
  const byName = new Map<string, Example>();
  for (const example of examples) {
    if (!byName.has(example.variant)) byName.set(example.variant, example);
  }
  const rank = (entry: Example) => order.includes(entry.variant) ? order.indexOf(entry.variant) : order.length;
  return [...byName.values()].sort((a,b) => rank(a) - rank(b));
}

const stemName = (module: string) =>
  module.split('/').pop()!.replace(/\.astro$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/ (\w)/g, s => s.toLowerCase());

const moduleGroup = (module: string): string | undefined => {
  const match = /^src\/components\/([^/]+)\//.exec(module);
  if (!match || match[1] === 'chort' || match[1] === 'ui') return undefined;
  return match[1][0].toUpperCase() + match[1].slice(1);
};

export function exampleFor(node: OutlineNode, mount: Mount): Example | undefined {
  if (!node.sample) return;
  const { source, instanceHint, sample } = node;
  const module = source.split(':')[0];
  const authored = module.startsWith('src/components/') && !module.startsWith('src/components/chort/');
  const name = sample.kind === 'component' || authored ? stemName(module) : names[sample.kind];
  return { ...sample, source, instanceHint, name, mount };
}

export const hasAstroSystem = (project: Project | null | undefined) =>
  !!project?.manifest && (sharedElements(project.manifest).length > 0 || (project.systemUsage?.astroComponents?.length ?? 0) > 0);

// Only group rendered examples. Each keeps its own original module and board anchor.
export function astroElements(project: Project | null, mounts: Mount[], outlines: Record<string, OutlineNode[]>) {
  const manifest = project?.manifest;
  const families = new Map<string, Family>();
  const shared = manifest ? sharedElements(manifest) : [];
  const discovered = project?.systemUsage?.astroComponents ?? [];
  if (!project || !manifest || (!shared.length && !discovered.length)) return { project, families };
  const system = manifest.system;
  const elements: SystemElement[] = [...system?.elements ?? []];
  const components: SystemComponent[] = [...system?.components ?? []];
  const ids = new Set([...manifest.boards, ...elements, ...components].map(e => e.id));
  const usage: SystemUsage = { unregisteredRepeats: [], unusedItems: [], ...project.systemUsage, items: { ...project.systemUsage?.items } };
  const sharedPaths = new Set(shared.map(item => item.path));
  const discoveredByPath = new Map(discovered.map(item => [item.source, item]));
  const paths = new Set([...sharedPaths, ...discoveredByPath.keys()]);
  const idByKey = new Map<string, string>();
  for (const mount of mounts) {
    for (const node of outlines[mount.id] ?? []) {
      const sample = exampleFor(node, mount);
      if (!sample) continue;
      const module = sample.source.split(':')[0];
      const disc = discoveredByPath.get(module);
      if (!paths.has(module) && !(sharedPaths.size > 0 && ['field','badge'].includes(sample.kind))) continue;
      const authored = !!disc && !sharedPaths.has(module);
      const composed = authored ? disc.kind === 'component' : sample.kind === 'component';
      const rawKey = authored
        ? 'astro-' + module.slice('src/components/'.length).replace(/\.astro$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-')
        : 'astro-' + (composed ? module.split('/').pop()!.split('.')[0] : sample.kind);
      let id = idByKey.get(rawKey);
      if (!id) {
        id = rawKey;
        while (ids.has(id)) id += '-';
        ids.add(id);
        idByKey.set(rawKey, id);
        const group = authored ? moduleGroup(module) : undefined;
        const item = { id, name: sample.name, ...(group && { group }), module, source: module, export: 'default' };
        (composed ? components : elements).push(item);
        families.set(id, { id, name: sample.name, examples: [] });
        usage.items[id] = { id, kind: composed ? 'component' : 'element', source: module, usedBy: [...(disc?.usedBy ?? [])], composes: [] };
      }
      families.get(id)!.examples.push(sample);
      const boards = usage.items[id].usedBy;
      if (!boards.includes(mount.id)) boards.push(mount.id);
    }
  }
  elements.sort((a,b) => Number(b.name === 'Button') - Number(a.name === 'Button'));
  return { project: { ...project, manifest: { ...manifest, system: { ...system, elements, components } }, systemUsage: usage }, families };
}
