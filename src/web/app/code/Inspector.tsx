import { useState } from 'react';
import {
  ALargeSmall, ArrowDown, ArrowRight, Baseline, Check, ChevronDown, Component, Copy, Droplet,
  FileCode2, FolderOpen, LayoutGrid, MessageCircle, PanelTop, Scan, SearchCheck, SlidersHorizontal,
  SquareRoundCorner, SquareSquare, Type, UnfoldHorizontal, X,
} from 'lucide-react';
import type { Board, Thread } from '../../../shared/code.ts';
import { Section } from '../editor/right/styles/Section.tsx';
import { IconButton, PlainButton, Segmented, SelectTrigger, Tabs, useCopy } from '../ui/controls.tsx';
import { Menu } from '../ui/Menu.tsx';
import { PANEL_BOUNDS, ResizeHandle, setPanelLayout, usePanelLayout } from '../ui/PanelResize.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { CheckTab, CommentsTab } from './InspectorExtras.tsx';
import { sourceLabel, type Pick } from './model.ts';
import { cleanPx, LiteralTextEditor, MotionBar, StyleField, type PlaybackControls } from './StyleFields.tsx';
import { SystemIdentitySection, SystemOriginCard, type ActiveSystemItem } from './SystemUsagePopover.tsx';
import { ColorRow, shortTokenName } from './TokenField.tsx';
import type { ProjectState } from './useProject.ts';

export type { ActiveSystemItem } from './SystemUsagePopover.tsx';

const DISPLAYS = [['block', 'Block'], ['flex', 'Flex'], ['inline-flex', 'Inline flex'], ['grid', 'Grid'], ['inline-block', 'Inline'], ['hidden', 'Hidden']] as const;
const WEIGHTS: [string, string][] = [['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'], ['600', 'Semibold'], ['700', 'Bold']];
const SIDES = [['T', 'padding-top'], ['R', 'padding-right'], ['B', 'padding-bottom'], ['L', 'padding-left']] as const;
const CANVAS_STATES = [
  { value: 'rest', label: 'Default' }, { value: 'hover', label: 'Hover' },
  { value: 'focus-visible', label: 'Focus' }, { value: 'active', label: 'Active' }, { value: 'open', label: 'Open' },
] as const;
const SYSTEM_STATES = [
  { value: 'rest', label: 'Default' }, { value: 'hover', label: 'Hover' },
  { value: 'focus-visible', label: 'Focus' }, { value: 'disabled', label: 'Disabled' },
] as const;

export type RightProps = {
  state: ProjectState; pick: Pick | null; board?: Board; boards?: Board[]; systemMode?: boolean;
  systemItem?: ActiveSystemItem | null; pickedSystem?: ActiveSystemItem | null;
  onJumpBoard?: (boardId: string) => void;
  onOpenSystemItem?: (id: string, kind: 'element' | 'component') => void;
  forced: string; force: (s: string) => void; comment: () => void;
  locate: (thread: Thread) => void; collapse: () => void; playback: PlaybackControls;
};

export function RightPanel({
  state, pick, board, boards = [], systemMode, systemItem, pickedSystem,
  onJumpBoard, onOpenSystemItem, forced, force, locate, collapse, playback,
}: RightProps) {
  const [tab, setTab] = useState<'inspect' | 'comments' | 'check'>('inspect');
  const [splitPad, setSplitPad] = useState(false);
  const [radiusMenu, setRadiusMenu] = useState<DOMRect | null>(null);
  const [copied, copy] = useCopy();
  const { rightWidth } = usePanelLayout();
  const count = state.threads.filter((t) => t.status === 'open').length;
  const usage = state.project?.systemUsage;
  const checkCount = (usage?.unregisteredRepeats.length ?? 0) + (usage?.unusedItems.length ?? 0);
  const elements = state.project?.manifest.system?.elements ?? [];
  const components = state.project?.manifest.system?.components ?? [];

  const findToken = (prop: string) => (pick ? state.theme.tokens.find((t) => t.name === pick.tokens[prop]) : undefined);
  const setStyle = (prop: string, value: string) => { if (pick) void state.style(pick.source, prop, value); };
  const radiusTokens = state.theme.tokens.filter((t) => t.group === 'Radius');
  const fontTokens = state.theme.tokens.filter((t) => t.name.startsWith('--font-'));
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
  const states = systemMode ? SYSTEM_STATES : CANVAS_STATES;
  const sourceTitle = pick ? sourceLabel(pick.source).split('.')[0] : '';

  return (
    <aside className="code-right" style={{ width: rightWidth }} aria-label="Inspector">
      <header className="code-switch">
        <Tabs
          fill
          label="Inspector panels"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'inspect', label: 'Inspect', icon: Scan },
            { value: 'comments', label: 'Comments', icon: MessageCircle, count },
            { value: 'check', label: 'Check', icon: SearchCheck, count: checkCount },
          ]}
        />
        <IconButton className="code-narrow-close" icon={X} label="Close inspector" onClick={collapse} />
      </header>
      <div className="code-scroll">
        {tab === 'inspect' && (
          <>
            {systemMode && systemItem && (
              <SystemIdentitySection
                systemItem={systemItem}
                boards={boards}
                elements={elements}
                components={components}
                onJumpBoard={onJumpBoard}
                onOpenSystemItem={onOpenSystemItem}
              />
            )}
            {pick ? (
              <>
                <section className="code-id-head">
                  {(!systemMode || !systemItem) && (
                    <>
                      <div className="code-id-title">
                        {pickedSystem?.kind === 'component'
                          ? <PanelTop size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />
                          : <Component size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />}
                        <h2>{pickedSystem?.item.name ?? sourceTitle}</h2>
                      </div>
                      <PlainButton className="code-id-src mono interactive" title={pick.source} onClick={() => copy(pick.source)}>
                        <span>{sourceLabel(pick.source)}</span>
                        {copied ? <Check size={12} /> : <Copy size={12} />}
                      </PlainButton>
                    </>
                  )}
                  {!systemMode && pickedSystem && (
                    <SystemOriginCard pickedSystem={pickedSystem} onOpenSystemItem={onOpenSystemItem} />
                  )}
                  <div className="code-state-strip" role="group" aria-label="Element state">
                    {states.map((s) => (
                      <PlainButton
                        key={s.value}
                        className={`code-state-btn interactive${s.value === forced ? ' is-active' : ''}`}
                        aria-pressed={s.value === forced}
                        onClick={() => force(s.value)}
                      >
                        {s.label}
                      </PlainButton>
                    ))}
                  </div>
                </section>

            {(pick.editable || pick.content?.expression) && (
              <Section title="Text">
                {pick.editable && pick.hash ? (
                  <LiteralTextEditor key={pick.source + '#' + pick.instanceHint + '#' + pick.hash} pick={pick} state={state} />
                ) : (
                  <div className="field field-row ins-field is-wide code-expr-row" title={pick.content?.expression ?? ''}>
                    <span className="code-expr-tag mono">{pick.content?.expression}</span>
                    <span className="code-expr-val">{pick.content?.value}</span>
                  </div>
                )}
              </Section>
            )}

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
                      <PlainButton
                        className={`ins-split interactive${splitPad ? ' is-pressed' : ''}`}
                        aria-label="Toggle padding sides"
                        aria-pressed={splitPad}
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setSplitPad((v) => !v); }}
                      >
                        <SlidersHorizontal size={12} strokeWidth={1.5} aria-hidden />
                      </PlainButton>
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
              <ColorRow label="Fill" prop="background-color" source={pick.source} computed={pick.styles['background-color'] || ''} token={findToken('background-color')} state={state} />
              <div className="ins-grid">
                <StyleField
                  key={pick.source + 'r' + (radiusToken?.name ?? pick.styles['border-radius'])}
                  label="Radius"
                  lead={SquareRoundCorner}
                  className={radiusTokens.length ? 'has-chevron' : ''}
                  value={radiusToken ? shortTokenName(radiusToken.name) : cleanPx(pick.styles['border-radius'])}
                  unit={radiusToken ? 'raw' : 'px'}
                  disabled={state.editing}
                  onCommit={(v) => setStyle('border-radius', v)}
                  trailing={
                    radiusTokens.length > 0 ? (
                      <PlainButton
                        className="ins-chevron-button"
                        aria-label="Radius tokens"
                        aria-haspopup="menu"
                        aria-expanded={!!radiusMenu}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const box = (e.currentTarget.closest('.ins-field') ?? e.currentTarget).getBoundingClientRect();
                          setRadiusMenu(radiusMenu ? null : box);
                        }}
                      >
                        <ChevronDown size={12} strokeWidth={2} className="ins-chevron" aria-hidden />
                      </PlainButton>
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
                  <span className="mono code-meta-val">{shadowToken ? shortTokenName(shadowToken.name) : pick.styles['box-shadow']}</span>
                </div>
              )}
            </Section>

            <Section title="Type">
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
                lead={<span className="mono ins-letter" aria-hidden>B</span>}
                className="ins-field ins-select is-wide"
                value={WEIGHTS.find(([w]) => w === pick.styles['font-weight'])?.[1] ?? pick.styles['font-weight'] ?? 'Regular'}
                disabled={state.editing}
                items={() => WEIGHTS.map(([w, text]) => ({ label: text, checked: pick.styles['font-weight'] === w, onSelect: () => setStyle('font-weight', w) }))}
              />
              <ColorRow label="Text color" prop="color" source={pick.source} computed={pick.styles.color || ''} token={findToken('color')} state={state} />
            </Section>

            <Section title="Motion">
              <MotionBar playback={playback} />
              {hasTransition && (
                <div className="ins-grid">
                  <div className="field field-row ins-field code-meta-field" title={durToken?.name ?? 'Duration'}>
                    <span className="mono code-meta-val">{durToken ? shortTokenName(durToken.name) : pick.styles['transition-duration'] || '0s'}</span>
                  </div>
                  <div className="field field-row ins-field code-meta-field" title={easeToken?.name ?? pick.styles['transition-timing-function']}>
                    <span className="mono code-meta-val">{easeToken ? shortTokenName(easeToken.name) : pick.styles['transition-timing-function'] || 'ease'}</span>
                  </div>
                </div>
              )}
            </Section>
            </>
            ) : !systemMode || !systemItem ? (
              <>
                <Section title="Project">
                  <div className="code-meta"><FolderOpen size={14} /><span>{state.project?.file}</span></div>
                  {board && <div className="code-meta mono"><FileCode2 size={14} /><span>{board.module}</span></div>}
                </Section>
                <Section title="Motion"><MotionBar playback={playback} /></Section>
              </>
            ) : (
              <Section title="Motion"><MotionBar playback={playback} /></Section>
            )}
          </>
        )}
        {tab === 'comments' && <CommentsTab state={state} locate={locate} />}
        {tab === 'check' && <CheckTab state={state} onSelectSystemItem={onOpenSystemItem} />}
      </div>
      <ResizeHandle
        axis="x"
        side="start"
        label="Resize inspector panel"
        value={rightWidth}
        min={PANEL_BOUNDS.right.min}
        max={PANEL_BOUNDS.right.max}
        onChange={(next, commit) => setPanelLayout({ rightWidth: next }, commit)}
        onReset={() => setPanelLayout({ rightWidth: PANEL_BOUNDS.right.default })}
      />
    </aside>
  );
}
