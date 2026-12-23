import { sharedElements } from '../../../shared/project-nav.ts';
import type { CodeMethods, ControlSample, OutlineNode, SystemElement, SystemUsage } from '../../../shared/code.ts';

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

export function exampleFor(node: OutlineNode, mount: Mount): Example | undefined {
  if (!node.sample) return;
  const { source, instanceHint, sample } = node;
  const name = sample.kind === 'component'
    ? source.split(':')[0].split('/').pop()!.replace(/\.astro$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/ (\w)/g, s => s.toLowerCase())
    : names[sample.kind];
  return { ...sample, source, instanceHint, name, mount };
}

// Only group rendered examples. Each keeps its own original module and board anchor.
export function astroElements(project: Project | null, mounts: Mount[], outlines: Record<string, OutlineNode[]>) {
  const manifest = project?.manifest;
  const families = new Map<string, Family>();
  const shared = manifest && sharedElements(manifest);
  if (!project || !manifest || !shared?.length) return { project, families };
  const system = manifest.system;
  const elements: SystemElement[] = [...system?.elements ?? []];
  const components = [...system?.components ?? []];
  const ids = new Set([...manifest.boards, ...elements, ...components].map(e => e.id));
  const usage: SystemUsage = { unregisteredRepeats: [], unusedItems: [], ...project.systemUsage, items: { ...project.systemUsage?.items } };
  const paths = new Set(shared.map(item => item.path));
  for (const mount of mounts) {
    for (const node of outlines[mount.id] ?? []) {
      const sample = exampleFor(node, mount);
      if (!sample) continue;
      const module = sample.source.split(':')[0];
      if (!paths.has(module) && !['field','badge'].includes(sample.kind)) continue;
      const composed = sample.kind === 'component';
      const key = 'astro-' + (composed ? module.split('/').pop()!.split('.')[0] : sample.kind);
      let id = key;
      while (ids.has(id)) id += '-';
      if (!families.has(id)) {
        const item = { id, name:sample.name, module, source:module, export:'default' };
        (composed ? components : elements).push(item);
        families.set(id, {id, name:sample.name, examples:[]});
        usage.items[id] = { id, kind: composed ? 'component' : 'element', source: module, usedBy: [], composes: [] };
      }
      families.get(id)!.examples.push(sample);
      const boards = usage.items[id].usedBy;
      if (!boards.includes(mount.id)) boards.push(mount.id);
    }
  }
  elements.sort((a,b) => Number(b.name === 'Button') - Number(a.name === 'Button'));
  return { project: { ...project, manifest: { ...manifest, system: { ...system, elements, components } }, systemUsage: usage }, families };
}
