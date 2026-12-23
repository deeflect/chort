import { useEffect, useState } from 'react';
import {
  ALargeSmall, ArrowDown, ArrowRight, ArrowUpRight, Baseline, Check, ChevronDown, Copy, Droplet,
  FileCode2, FolderOpen, LayoutGrid, MessageCircle, Scan, SearchCheck, SlidersHorizontal,
  SquareRoundCorner, SquareSquare, Type, UnfoldHorizontal, X,
} from 'lucide-react';
import type { Board, CheckRun, SystemUsage, Thread } from '../../../shared/code.ts';
import { Section } from '../editor/right/styles/Section.tsx';
import { fileName } from '../TabBar.tsx';
import { Chip, IconButton, IconTile, Segmented, SelectTrigger, Tabs, useCopy } from '../ui/controls.tsx';
import { Menu } from '../ui/Menu.tsx';
import { PANEL_BOUNDS, ResizeHandle, setPanelLayout, usePanelLayout } from '../ui/PanelResize.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { ImpactSections, type ImpactView } from './ImpactPanel.tsx';
import { CheckTab, CommentsTab } from './InspectorExtras.tsx';
import { sourceLabel, type Pick } from './model.ts';
import { CallPropFields } from './PropFields.tsx';
import { cleanPx, LiteralTextEditor, MotionBar, StyleField, type PlaybackControls } from './StyleFields.tsx';
import { boardCountLabel, SystemIdentitySection, type ActiveSystemItem } from './SystemUsagePopover.tsx';
import { exampleKey, LayerInspector, layerName, SampleInspector } from './Samples.tsx';
import type { Example, Mount } from './astro-elements.ts';
import { CodeTokens } from './CodeTokens.tsx';
import { ColorRow, shortTokenName } from './TokenField.tsx';
import type { ProjectState } from './useProject.ts';

export type { ActiveSystemItem } from './SystemUsagePopover.tsx';

const DISPLAYS = [['block', 'Block'], ['flex', 'Flex'], ['inline-flex', 'Inline flex'], ['grid', 'Grid'], ['inline-block', 'Inline'], ['hidden', 'Hidden']] as const;
const WEIGHTS: [string, string][] = [['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'], ['600', 'Semibold'], ['700', 'Bold']];
const SIDES = [['T', 'padding-top'], ['R', 'padding-right'], ['B', 'padding-bottom'], ['L', 'padding-left']] as const;
const SYSTEM_GRAPH_RULES = new Set(['cross-board-import', 'layer-violation', 'unregistered-repeat', 'unused-system-item', 'orphan-module']);
export function systemIssueCount(usage?: SystemUsage, report?: ProjectState['report']): number {
  const coverage = report?.coverage;
  const repeats = coverage?.unregisteredRepeats ?? usage?.unregisteredRepeats ?? [];
  const unused = coverage?.unusedItems ?? usage?.unusedItems ?? [];
  const violations = coverage?.layerViolations ?? usage?.layerViolations ?? [];
  const orphans = coverage?.orphanModules ?? usage?.orphanModules ?? [];
  const lint = (report?.lint ?? []).filter(issue => !SYSTEM_GRAPH_RULES.has(issue.rule));
  return repeats.length + unused.length + violations.length + orphans.length + lint.length;
}

export type RightProps = {
  state: ProjectState; pick: Pick | null; board?: Board; boards?: Board[]; systemMode?: boolean;
  systemItem?: ActiveSystemItem | null; pickedSystem?: ActiveSystemItem | null;
  onJumpBoard?: (boardId: string, run?: CheckRun) => void;
  onOpenSystemItem?: (id: string, kind: 'element' | 'component') => void;
  impact?: ImpactView;
  canInspect: boolean; inspectRequest: number; mount?: Mount; example?: Example; options: Example[]; chooseExample: (e: Example) => void;
  forced: string; force: (s: string) => void; comment: () => void;
  locate: (thread: Thread) => void; collapse: () => void; playback: PlaybackControls;
};

export function RightPanel({
  state, pick, board, boards = [], systemMode, systemItem, pickedSystem,
  canInspect, inspectRequest, mount, example, options, chooseExample, onJumpBoard, onOpenSystemItem, impact, forced, force, locate, collapse, playback,
}: RightProps) {
  const { manualEditing } = state;
  const [selectedTab, setTab] = useState<'inspect' | 'comments' | 'check'>('inspect');
  useEffect(() => { if (inspectRequest) setTab('inspect'); }, [inspectRequest]);
  const tab = !canInspect && selectedTab === 'inspect' ? 'comments' : selectedTab;
  const [splitPad, setSplitPad] = useState(false);
  const [radiusMenu, setRadiusMenu] = useState<DOMRect | null>(null);
  const [copied, copy] = useCopy();
  const starter = systemMode ? systemItem?.item : board;
  const { rightWidth } = usePanelLayout();
  const count = state.threads.filter((t) => t.status === 'open').length;
  const checkCount = state.report ? systemIssueCount(state.project?.systemUsage, state.report) : undefined;
  const elements = state.project?.manifest.system?.elements ?? [];
  const components = state.project?.manifest.system?.components ?? [];
  const impactSections = impact && (
    <ImpactSections impact={impact} pick={pick} boards={boards} onJumpBoard={onJumpBoard} canUndo={state.history.length > 0 && !state.editing} undo={() => void state.undo()} />
  );

  const findToken = (prop: string) => (pick ? state.theme.tokens.find((t) => !t.theme && t.name === pick.tokens[prop]) : undefined);
  const setStyle = (prop: string, value: string) => { if (pick) void state.style(pick.source, pick.hash, prop, value); };
  const radiusTokens = state.theme.tokens.filter((t) => !t.theme && t.group === 'Radius');
  const fontTokens = state.theme.tokens.filter((t) => !t.theme && t.name.startsWith('--font-'));
  const display = pick?.styles.display || 'block';
  const displayLabel = DISPLAYS.find(([v]) => v === display)?.[1] ?? display;
  const isFlex = display === 'flex' || display === 'inline-flex';
  const opacityPct = pick?.styles.opacity ? `${Math.round(parseFloat(pick.styles.opacity) * 100)}%` : '100%';
  const radiusToken = findToken('border-radius');
  const fontToken = findToken('font-family');
  const shadowToken = findToken('box-shadow');
  const durToken = findToken('transition-duration');
  const easeToken = findToken('transition-timing-function');
  const hasShadow = !!shadowToken || (!!pick?.styles['box-shadow'] && pick.styles['box-shadow'] !== 'none');
  const hasTransition = !!durToken || !!easeToken || (!!pick?.styles['transition-duration'] && pick.styles['transition-duration'] !== '0s') || (!!pick?.styles.transform && pick.styles.transform !== 'none');
  const hasText = !!pick && (['Text', 'Heading'].includes(layerName(pick)) || !!pick.content?.value.trim() || !!example?.label);
  // What an edit here reaches, said beside the name before anything is changed.
  const shared = systemMode ? systemItem : pickedSystem;
  const reach = shared?.usage?.usedBy.length ?? impact?.scope?.boards.length ?? 0;
  const reachLabel = reach > 1 ? `Shared across ${reach} boards` : shared ? `Used on ${boardCountLabel(reach)}` : '';
  const scope = reachLabel && (pickedSystem && !systemMode && onOpenSystemItem ? (
    <Chip className="code-scope" title="Open in System" trailing={<ArrowUpRight size={12} strokeWidth={1.5} aria-hidden />}
      onClick={() => onOpenSystemItem(pickedSystem.item.id, pickedSystem.kind)}>{reachLabel}</Chip>
  ) : <p className="code-impact-note">{reachLabel}</p>);
  const source = example?.source ?? pick?.source;
  const details = source && <>
    <section className="code-id-head">
      <Chip className="code-id-src" title={`Copy ${source}`} onClick={() => copy(source)}
        trailing={copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}>{sourceLabel(source)}</Chip>
      {systemMode && systemItem && <SystemIdentitySection systemItem={{...systemItem, item:{...systemItem.item, source:source.split(':')[0]}}} boards={boards} elements={elements} components={components} onJumpBoard={onJumpBoard} onOpenSystemItem={onOpenSystemItem} />}
    </section>
    {pick?.source === source && impactSections}
    <Section title="Motion">
      <MotionBar playback={playback} />
      {pick && hasTransition && (
        <div className="ins-grid">
          <div className="field field-row ins-field code-meta-field" title={durToken?.name ?? 'Duration'}>
            <span className="code-meta-val">{durToken ? shortTokenName(durToken.name) : pick.styles['transition-duration'] || '0s'}</span>
          </div>
          <div className="field field-row ins-field code-meta-field" title={easeToken?.name ?? pick.styles['transition-timing-function']}>
            <span className="code-meta-val">{easeToken ? shortTokenName(easeToken.name) : pick.styles['transition-timing-function'] || 'ease'}</span>
          </div>
        </div>
      )}
    </Section>
  </>;

  return (
    <aside className="code-right" style={{ width: rightWidth }} aria-label={canInspect ? 'Inspector' : 'Comments and checks'}>
      <header className="code-switch">
        <Tabs
          fill
          label={canInspect ? 'Inspector panels' : 'Review panels'}
          value={tab}
          onChange={setTab}
          options={[
            ...(canInspect ? [{ value: 'inspect' as const, label: 'Inspect', icon: Scan }] : []),
            { value: 'comments', label: 'Comments', icon: MessageCircle, count },
            { value: 'check', label: 'Check', icon: SearchCheck, count: checkCount },
          ]}
        />
        <IconButton className="code-narrow-close" icon={X} label={canInspect ? 'Close inspector' : 'Close comments and checks'} onClick={collapse} />
      </header>
      <div className="code-scroll" key={tab === 'inspect' && pick ? [pick.boardId, pick.source, pick.instanceHint, pick.hash].join(':') : tab}>
        {((tab === 'inspect' && !pick && !example) || (!manualEditing && tab === 'comments')) && starter?.origin?.seeded && state.project && (
          <Section title="Starter code">
            <div className="code-meta"><FileCode2 size={14} /><span>{starter.name} · rev {starter.origin.rev}</span></div>
          </Section>
        )}
        {tab === 'inspect' && (
          <>
            {example ? (
              <SampleInspector key={exampleKey(example)} example={example} forced={forced} force={force} options={options} choose={chooseExample} scope={scope}>
                {details}
              </SampleInspector>
            ) : pick ? (
              <LayerInspector pick={pick} mount={mount} forced={forced} force={force} scope={scope}>{details}</LayerInspector>
            ) : systemMode && systemItem && (
              <SystemIdentitySection systemItem={systemItem} boards={boards} elements={elements} components={components} onJumpBoard={onJumpBoard} onOpenSystemItem={onOpenSystemItem} />
            )}
            {!example && !pick && manualEditing && <CodeTokens state={state} />}
            {manualEditing && pick?.source.includes('.astro:') && <p className="code-muted">Astro layers are read-only here. Leave a comment or edit the source.</p>}
            {manualEditing && pick && !pick.source.includes('.astro:') && <>
            {(pick.editable || pick.content?.expression) && (
              <Section title="Text">
                {pick.editable && pick.hash ? (
                  <LiteralTextEditor key={pick.source + '#' + pick.instanceHint + '#' + pick.hash} pick={pick} state={state} />
                ) : (
                  <div className="field field-row ins-field is-wide code-expr-row" title={pick.content?.expression ?? ''}>
                    <span className="code-expr-tag code-sample">{pick.content?.expression}</span>
                    <span className="code-expr-val">{pick.content?.value}</span>
                  </div>
                )}
              </Section>
            )}

            <CallPropFields pick={pick} state={state} />

            <Section title="Layout">
              <div className="ins-grid">
                <SelectTrigger
                  label="Display"
                  lead={<LayoutGrid size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />}
                  className="ins-field ins-select"
                  value={displayLabel}
                  disabled={state.editing}
                  items={() => DISPLAYS.map(([val, text]) => ({ label: text, checked: display === val, onSelect: () => setStyle('display', val) }))}
                />
                {isFlex ? (
                  <Segmented
                    row
                    label="Flex direction"
                    value={pick.styles['flex-direction']?.startsWith('column') ? 'column' : 'row'}
                    onChange={(dir) => setStyle('flex-direction', dir)}
                    options={[{ value: 'row', icon: ArrowRight, label: 'Row' }, { value: 'column', icon: ArrowDown, label: 'Column' }]}
                  />
                ) : (
                  <StyleField key={pick.source + 'gap-inline' + pick.styles.gap} label="Gap" lead={UnfoldHorizontal} value={pick.styles.gap === 'normal' ? '0px' : cleanPx(pick.styles.gap)} disabled={state.editing} onCommit={(v) => setStyle('gap', v)} />
                )}
                <StyleField key={pick.source + 'w' + pick.styles.width} label="Width" lead="W" value={cleanPx(pick.styles.width)} disabled={state.editing} onCommit={(v) => setStyle('width', v)} />
                <StyleField key={pick.source + 'h' + pick.styles.height} label="Height" lead="H" value={cleanPx(pick.styles.height)} disabled={state.editing} onCommit={(v) => setStyle('height', v)} />
                <StyleField
                  key={pick.source + 'p' + pick.styles.padding}
                  label="Padding"
                  lead={SquareSquare}
                  className="has-split"
                  value={cleanPx(pick.styles.padding)}
                  disabled={state.editing}
                  onCommit={(v) => setStyle('padding', v)}
                  trailing={
                    <Tooltip label={splitPad ? 'All sides' : 'Individual sides'}>
                      <IconTile
                        icon={SlidersHorizontal}
                        label="Toggle padding sides"
                        pressed={splitPad}
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setSplitPad((v) => !v); }}
                      />
                    </Tooltip>
                  }
                />
                {isFlex && (
                  <StyleField key={pick.source + 'gap' + pick.styles.gap} label="Gap" lead={UnfoldHorizontal} value={pick.styles.gap === 'normal' ? '0px' : cleanPx(pick.styles.gap)} disabled={state.editing} onCommit={(v) => setStyle('gap', v)} />
                )}
              </div>
              {splitPad && (
                <div className="ins-quad">
                  {SIDES.map(([short, prop]) => (
                    <StyleField key={pick.source + prop + pick.styles[prop]} label={prop} lead={short} value={cleanPx(pick.styles[prop])} disabled={state.editing} onCommit={(v) => setStyle(prop, v)} />
                  ))}
                </div>
              )}
            </Section>

            <Section title="Appearance">
              <ColorRow label="Fill" prop="background-color" source={pick.source} hash={pick.hash} computed={pick.styles['background-color'] || ''} token={findToken('background-color')} state={state} />
              <div className="ins-grid">
                <StyleField
                  key={pick.source + 'r' + (radiusToken?.name ?? pick.styles['border-radius'])}
                  label="Radius"
                  lead={SquareRoundCorner}
                  className={radiusTokens.length ? 'has-split' : ''}
                  value={radiusToken ? shortTokenName(radiusToken.name) : cleanPx(pick.styles['border-radius'])}
                  unit={radiusToken ? 'raw' : 'px'}
                  disabled={state.editing}
                  onCommit={(v) => setStyle('border-radius', v)}
                  trailing={
                    radiusTokens.length > 0 ? (
                      <IconTile
                        icon={ChevronDown}
                        label="Radius tokens"
                        aria-haspopup="menu"
                        aria-expanded={!!radiusMenu}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const box = (e.currentTarget.closest('.ins-field') ?? e.currentTarget).getBoundingClientRect();
                          setRadiusMenu(radiusMenu ? null : box);
                        }}
                      />
                    ) : undefined
                  }
                />
                <StyleField key={pick.source + 'op' + opacityPct} label="Opacity" lead={Droplet} value={opacityPct} unit="%" disabled={state.editing} onCommit={(v) => setStyle('opacity', v)} />
              </div>
              {radiusMenu && (
                <Menu
                  anchor={radiusMenu}
                  label="Radius tokens"
                  onClose={() => setRadiusMenu(null)}
                  items={[
                    ...radiusTokens.map((t) => ({ label: `${shortTokenName(t.name)} (${t.value})`, checked: radiusToken?.name === t.name, onSelect: () => setStyle('border-radius', `var(${t.name})`) })),
                    { label: 'full (9999px)', onSelect: () => setStyle('border-radius', '9999px') },
                    { label: 'none (0px)', onSelect: () => setStyle('border-radius', '0px') },
                  ]}
                />
              )}
              {hasShadow && (
                <div className="field field-row ins-field is-wide code-meta-field" title={shadowToken?.value ?? pick.styles['box-shadow']}>
                  <span className="code-meta-key">Shadow</span>
                  <span className="code-meta-val">{shadowToken ? shortTokenName(shadowToken.name) : pick.styles['box-shadow']}</span>
                </div>
              )}
            </Section>

            {hasText && <Section title="Type">
              {fontTokens.length > 0 ? (
                <SelectTrigger
                  label="Font family"
                  lead={<Type size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />}
                  className="ins-field ins-select is-wide"
                  value={fontToken ? shortTokenName(fontToken.name) : (pick.styles['font-family'] || '').split(',')[0].replace(/['"]/g, '')}
                  disabled={state.editing}
                  items={() => fontTokens.map((t) => ({ label: shortTokenName(t.name), checked: fontToken?.name === t.name, onSelect: () => setStyle('font-family', `var(${t.name})`) }))}
                />
              ) : (
                <div className="field field-row ins-field is-wide code-meta-field">
                  <Type size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />
                  <span className="code-meta-val">{(pick.styles['font-family'] || '—').split(',')[0].replace(/['"]/g, '')}</span>
                </div>
              )}
              <div className="ins-grid">
                <StyleField key={pick.source + 'fs' + pick.styles['font-size']} label="Font size" lead={ALargeSmall} value={cleanPx(pick.styles['font-size'])} disabled={state.editing} onCommit={(v) => setStyle('font-size', v)} />
                <StyleField key={pick.source + 'lh' + pick.styles['line-height']} label="Line height" lead={Baseline} value={cleanPx(pick.styles['line-height'])} unit="raw" disabled={state.editing} onCommit={(v) => setStyle('line-height', v)} />
              </div>
              <SelectTrigger
                label="Font weight"
                lead={<span className="ins-letter" aria-hidden>B</span>}
                className="ins-field ins-select is-wide"
                value={WEIGHTS.find(([w]) => w === pick.styles['font-weight'])?.[1] ?? pick.styles['font-weight'] ?? 'Regular'}
                disabled={state.editing}
                items={() => WEIGHTS.map(([w, text]) => ({ label: text, checked: pick.styles['font-weight'] === w, onSelect: () => setStyle('font-weight', w) }))}
              />
              <ColorRow label="Text color" prop="color" source={pick.source} hash={pick.hash} computed={pick.styles.color || ''} token={findToken('color')} state={state} />
            </Section>}

            </>}
            {!pick && !example && <>
              {(!systemMode || !systemItem) && <Section title="Project">
                <div className="code-meta" title={state.project?.file}><FolderOpen size={14} /><span>{state.project ? fileName(state.project.file) : ''}</span></div>
                {board && <div className="code-meta" title={board.module}><FileCode2 size={14} /><span>{board.module}</span></div>}
              </Section>}
              <Section title="Motion"><MotionBar playback={playback} /></Section>
            </>}
          </>
        )}
        {tab === 'comments' && <CommentsTab state={state} locate={locate} onJumpBoard={onJumpBoard} />}
        {tab === 'check' && <CheckTab state={state} onJumpBoard={onJumpBoard} onSelectSystemItem={onOpenSystemItem} />}
      </div>
      <ResizeHandle
        axis="x"
        side="start"
        label={canInspect ? 'Resize inspector panel' : 'Resize comments and checks'}
        value={rightWidth}
        min={PANEL_BOUNDS.right.min}
        max={PANEL_BOUNDS.right.max}
        onChange={(next, commit) => setPanelLayout({ rightWidth: next }, commit)}
        onReset={() => setPanelLayout({ rightWidth: PANEL_BOUNDS.right.default })}
      />
    </aside>
  );
}
