import { useMemo, useRef, type ReactNode } from 'react';
import { Archive, ArrowUpRight, ChartColumn, ChartLine, ChartPie, Check, CircleHelp, Component, File, FileText, Image, Info, LayoutGrid, LayoutTemplate, Lock, PenTool, Plus, Presentation, Spline, SwatchBook, Table, Workflow, X, type LucideIcon } from 'lucide-react';
import { ALL_FLOWS, projectLinks, projectPages, type ProjectIndex } from '../../shared/project-nav.ts';
import { openImplementation } from './editor/handoff.ts';
import { openTab, useClient } from './store.ts';
import { LiveGlyph, type GlyphState } from './ui/glyph/Glyph.tsx';
import { IconButton, Row } from './ui/controls.tsx';
import { PANEL_BOUNDS, ResizeHandle, setPanelLayout, usePanelLayout } from './ui/PanelResize.tsx';
import { Tooltip } from './ui/Tooltip.tsx';
import './ProjectNav.css';

// Page icons: the fixed names core accepts (src/core/doc/validate.ts), each drawn as one lucide icon. No icon = File.
export const PAGE_ICONS: Record<string, LucideIcon> = {
  paper: FileText, design: PenTool, vector: Spline, blueprint: LayoutTemplate, swatches: SwatchBook, images: Image,
  presentation: Presentation, table: Table, 'bar-chart': ChartColumn, 'line-chart': ChartLine, 'pie-chart': ChartPie, arrow: ArrowUpRight,
  check: Check, cross: X, info: Info, question: CircleHelp, padlock: Lock,
};
export const pageIcon = (name?: string) => (name && PAGE_ICONS[name]) || File;

export function useLinkedProject(file: string) {
  const { files } = useClient();
  return useMemo(() => {
    const link = projectLinks(files).get(file);
    const code = link && files.find(item => item.file === link.code);
    if (code?.projectIndex && link) return { ...link, name: code.name, ...code.projectIndex };
  }, [file, files]);
}
type Linked = NonNullable<ReturnType<typeof useLinkedProject>>;

export function openCode(file: string, flow?: string) {
  openImplementation({ file, id: flow ?? '', kind: flow ? 'flow' : 'system' }, openTab);
}

let destination: { file: string; page?: string } | undefined;
export function openDraft(file: string, page?: string) {
  destination = { file, page };
  openTab(file);
}
export function takeDraft(file: string) {
  const target = destination;
  destination = undefined;
  return target?.file === file ? target : undefined;
}

function DraftLinks({ project, editable }: { project: Linked; editable: boolean }) {
  const { pagesHeight } = usePanelLayout();
  const doc = useClient().documents.get(project.draft)?.doc;
  const items = doc ? projectPages(doc) : project.pages;
  return <section className="project-draft" aria-label="Draft">
    <div className="project-heading">Draft
      {editable && <Tooltip label="Add page"><IconButton icon={Plus} label="Add page" onClick={() => openDraft(project.draft)} /></Tooltip>}
    </div>
    <div className="project-pages" style={{ maxHeight: pagesHeight ?? undefined }}>
      {items.map(item => {
        if ('divider' in item) return <div role="separator" key={item.divider} />;
        return <Row key={item.id} size="small" className="page-button" icon={item.archive ? Archive : pageIcon(item.icon)} label={item.name} onClick={() => openDraft(project.draft, item.id)} />;
      })}
    </div>
  </section>;
}

type CodeState = Pick<ProjectIndex, 'flows' | 'system'> & {
  selected: string | null;
  choose: (flow?: string) => void;
  issues: number;
  editable: boolean;
  flowWork: (flow: string) => GlyphState | undefined;
  systemWork?: GlyphState;
};
export function ProjectNav({ project, children, code }: { project: Linked; children?: ReactNode; code?: CodeState }) {
  const { flowsHeight } = usePanelLayout();
  const flowList = useRef<HTMLDivElement>(null);
  const { flows, system } = code ?? project;
  const choose = code?.choose ?? ((flow?: string) => openCode(project.code, flow));
  const rows: ProjectIndex['flows'] = flows.length > 1
    ? [[ALL_FLOWS, flows.reduce((total, [, count]) => total + count, 0)], ...flows] : flows;
  return <nav className="project-nav" aria-label="Project">
    {children ?? <DraftLinks project={project} editable={!!code?.editable} />}
    <section className="project-code" aria-label="Code">
      <div className="project-heading">Code</div>
      <div ref={flowList} className="project-flows" style={{ maxHeight: flowsHeight ?? undefined }}>
        {rows.map(([name, count]) => <Row key={name} size="small" className="project-link project-flow" icon={name === ALL_FLOWS ? LayoutGrid : Workflow} label={name === ALL_FLOWS ? 'All flows' : name}
          aria-pressed={code?.selected === name} trailing={<LiveGlyph state={code?.flowWork(name)} fallback={count} />} onClick={() => choose(name)} />)}
      </div>
      {rows.length > 1 && <ResizeHandle axis="y" side="bottom" label="Resize flows list"
        value={flowsHeight ?? PANEL_BOUNDS.flows.default} min={PANEL_BOUNDS.flows.min} max={PANEL_BOUNDS.flows.max}
        onStart={() => flowList.current?.getBoundingClientRect().height ?? PANEL_BOUNDS.flows.default}
        onChange={(next, commit) => setPanelLayout({ flowsHeight: next }, commit)}
        onReset={() => setPanelLayout({ flowsHeight: null })} />}
      <div className="code-system-nav">
        <Row size="small" className="project-link project-system" icon={Component} label="System" aria-pressed={code?.selected === null}
          trailing={<LiveGlyph state={code?.systemWork} fallback={<>{!!code?.issues && <span className="project-issues" title={`${code.issues} design system ${code.issues === 1 ? 'issue' : 'issues'}. Open System to review.`} role="img" aria-label={`${code.issues} design system ${code.issues === 1 ? 'issue' : 'issues'}`} />}{system}</>} />} onClick={() => choose()} />
      </div>
    </section>
  </nav>;
}
