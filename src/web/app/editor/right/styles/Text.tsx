import { Fragment, useEffect, useRef, useState } from 'react';
import { ALargeSmall, AlignCenter, ArrowRightToLine, Hash, Ligature, Equal, WrapText, SlidersHorizontal, AlignJustify, AlignLeft, AlignRight, ArrowDownToLine, ArrowUpToLine, FoldVertical, Baseline, BetweenVerticalStart, CaseUpper, Grid2x2, Italic, Pencil, Strikethrough, TextWrap, Type, Underline, Unlink } from 'lucide-react';
import { isSystemFontFamily } from '../../../../../shared/font-family.ts';
import { api } from '../../../../client/api.ts';
import { clamped, decoration, FEATURES, readFeatures, truncated, writeDecoration, writeFeature, writeLines, writeTruncate, writeWrap } from '../../../../inspect/box.ts';
import { authored, FRAME_TEXT, OPTIONS, shownExtras, write } from '../../../../inspect/model.ts';
import { applyStyle, detachStyle, styleOf, textStyles, type Member, type TextStyle } from '../../../../inspect/textstyle.ts';
import { Checkbox, IconButton, Segmented, SelectTrigger, ToggleGroup } from '../../../ui/controls.tsx';
import { Popover } from '../../../ui/Popover.tsx';
import { TextSample } from '../../../ui/Menu.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { Picker } from './Picker.tsx';
import { Section } from './Section.tsx';
import { choice, NumberField, Select } from './NumberField.tsx';
import { apply, field, title, toggleText, type Ctx } from './context.ts';
import { formatNumber, parseNumber } from './logic.ts';
import { textStyleOf } from '../../logic.ts';
import { rememberText, run } from '../../state.ts';
import { resolved } from './Tokens.tsx';
import { ExtraRow, Num } from './Size.tsx';

type Font = { family: string; weights: number[] };
let fonts: Promise<Font[]> | null = null;
const WEIGHTS: Record<string, string> = { 100: 'Thin', 200: 'Extra Light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semi Bold', 700: 'Bold', 800: 'Extra Bold', 900: 'Black' };
const family = (css: string) => css.split(',')[0]?.trim().replace(/^["']|["']$/g, '') ?? '';

type Put = (id: string, css: string) => void;
function FontFamily({ ctx, put }: { ctx: Ctx; put: Put }) {
  const value = field(ctx, 'fontFamily');
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [list, setList] = useState<Font[]>([]);
  useEffect(() => { if (anchor) void (fonts ??= api('fonts.list', {}) as Promise<Font[]>).then(setList).catch(() => { fonts = null; }); }, [anchor]);
  const current = family(value.value);
  return <>
    <SelectTrigger label="Font family" className="ins-field ins-select is-wide" value={value.mixed ? 'Mixed' : current} dot={value.byAgent === true} open={!!anchor}
      onOpen={trigger => setAnchor(anchor ? null : trigger.getBoundingClientRect())} />
    {anchor && <Picker anchor={anchor} label="Font family" onClose={() => setAnchor(null)}
      rows={list.map(font => ({ key: font.family, label: font.family, checked: font.family === current }))}
      onPick={name => put('fontFamily', /^[\w-]+$/.test(name) ? name : `"${name}"`)} />}
  </>;
}

function FontWeight({ ctx, put }: { ctx: Ctx; put: Put }) {
  const value = field(ctx, 'fontWeight');
  const familyField = field(ctx, 'fontFamily');
  const raw = familyField.mixed ? '' : family(resolved(ctx.doc, familyField.value));
  const name = raw && !/^var\(/i.test(raw) && !isSystemFontFamily(raw) ? raw : '';
  const [weights, setWeights] = useState<number[]>([400, 700]);
  useEffect(() => {
    if (!name) { setWeights([400, 700]); return; }
    let live = true;
    api('fonts.info', { family: name }).then(info => {
      if (!live) return;
      const list = (info as Font).weights;
      setWeights(list?.length ? list : [400, 700]);
    }).catch(() => { if (live) setWeights([400, 700]); });
    return () => { live = false; };
  }, [name]);
  return <Select label="Font weight" value={value.mixed ? 'Mixed' : WEIGHTS[value.value] ?? value.value} dot={value.byAgent}
    items={() => weights.map(weight => choice(WEIGHTS[weight] ?? String(weight), String(weight) === value.value, () => put('fontWeight', String(weight)), undefined, { style: { fontWeight: weight } }))} />;
}

const MEMBER_OF: Record<string, Member> = { fontFamily: 'family', fontSize: 'size', fontWeight: 'weight', lineHeight: 'line', letterSpacing: 'tracking' };
// "IBM Plex Sans · 15/24": the style's family, then size over line height.
function styleDetail(ctx: Ctx, style: TextStyle) {
  const value = (member: Member) => style.tokens[member] ? resolved(ctx.doc, ctx.doc.tokens[style.tokens[member]!] ?? '') : '';
  return [family(value('family')), [value('size'), value('line')].filter(Boolean).join('/')].filter(Boolean).join(' · ');
}

const FEATURE_ICON = { tnum: [Hash, 'Tabular numbers'], liga: [Ligature, 'Ligatures'], smcp: [ALargeSmall, 'Small caps'] } as const;
type Wrap = 'wrap' | 'nowrap' | 'balance';

const OPTION_LABEL: Record<string, string> = { smoothing: 'Smoothing', synthesis: 'Synthesis', overflowWrap: 'Overflow wrap', wordBreak: 'Word break', whiteSpace: 'White space', numbers: 'Numbers', paintOrder: 'Paint order' };
// Line breaking, then rendering; every OPTIONS id appears once.
const OPTION_GROUPS = [['overflowWrap', 'wordBreak', 'whiteSpace'], ['numbers', 'smoothing', 'synthesis', 'paintOrder']];
// One rendering option as a select; Default removes the declaration and reads as unset.
function Option({ ctx, id }: { ctx: Ctx; id: string }) {
  const { property, values } = OPTIONS[id], value = authored(ctx.single!, property), label = OPTION_LABEL[id];
  return <div className="ins-more-row">
    <span className="ins-more-label">{label}</span>
    <Select label={label} className={value ? '' : 'is-unset'} value={!value ? 'Default' : values.includes(value) ? title(value) : '-'}
      items={() => ['', ...values].map(next => choice(next ? title(next) : 'Default', next === value, () => apply(() => write(id, next, ctx.nodes, ctx.facts))))} />
  </div>;
}

// Text details: wrap mode and OpenType switches (text only), then the rendering options. Truncate counts as no wrap and owns white-space.
function TextMore({ ctx, anchor, onClose }: { ctx: Ctx; anchor: DOMRect; onClose: () => void }) {
  const node = ctx.single!;
  const extras = shownExtras(node, 'text', ctx.facts.parent ?? null);
  const features = authored(node, 'font-feature-settings');
  const checked = readFeatures(features);
  const authoredWrap = authored(node, 'text-wrap');
  const wrap: Wrap = truncated(node) || authoredWrap === 'nowrap' ? 'nowrap' : authoredWrap === 'balance' ? 'balance' : 'wrap';
  return <Popover anchor={anchor} label="Text details" onClose={onClose} className="ins-text-more">
    <div className="ins-more-row">
      <span className="ins-more-label">Wrap</span>
      <Segmented row label="Wrap" value={wrap} onChange={value => value !== wrap && apply(() => writeWrap(ctx.nodes, value))}
        options={[{ value: 'wrap', icon: WrapText, label: 'Wrap' }, { value: 'nowrap', icon: ArrowRightToLine, label: 'No wrap' }, { value: 'balance', icon: Equal, label: 'Balance' }]} />
    </div>
    <div className="ins-more-row">
      <span className="ins-more-label">OpenType</span>
      <ToggleGroup label="OpenType" items={(Object.keys(FEATURES) as (keyof typeof FEATURES)[]).map(key => ({ icon: FEATURE_ICON[key][0], label: FEATURE_ICON[key][1], pressed: checked[key],
        onClick: () => apply(() => writeFeature(ctx.nodes, features, key, !checked[key])) }))} />
    </div>
    {OPTION_GROUPS.map(group => <Fragment key={group[0]}>
      <div className="ins-more-divider" role="separator" />
      {group.filter(id => !(id === 'whiteSpace' && truncated(node))).map(id => <Option key={id} ctx={ctx} id={id} />)}
    </Fragment>)}
    {extras.length > 0 && <><div className="ins-more-divider" role="separator" />{extras.map(extra => <ExtraRow key={extra.id} ctx={ctx} extra={extra} />)}</>}
  </Popover>;
}

export function Text(ctx: Ctx) {
  const textAlign = field(ctx, 'textAlign').value;
  const current = textAlign === 'center' ? 'center' : textAlign === 'right' || textAlign === 'end' ? 'right' : textAlign === 'justify' ? 'justify' : 'left';
  const node = ctx.single!;
  // In range mode the toggles show and flip the range (a run's text-decoration-line adds to the node's lines).
  const range = ctx.range, nodeLines = decoration(authored(node, 'text-decoration') || 'none');
  const italic = range ? range.nodes.every(item => authored(item, 'font-style') === 'italic') : authored(node, 'font-style') === 'italic';
  const ranged = (key: 'underline' | 'strike') => range!.nodes.every(item => nodeLines?.[key] || authored(item, 'text-decoration-line').split(' ').includes(key === 'underline' ? 'underline' : 'line-through'));
  const lines = range && nodeLines ? { ...nodeLines, underline: ranged('underline'), strike: ranged('strike') } : nodeLines;
  const transform = authored(node, 'text-transform') || 'none';
  const caseField = field(ctx, 'textTransform');
  // A change to the selected text node's type or colour becomes the style for new text.
  const style = JSON.stringify(textStyleOf(node.styles)), seen = useRef({ id: node.id, style });
  useEffect(() => { if (node.type === 'text' && seen.current.id === node.id && seen.current.style !== style) rememberText(JSON.parse(style)); seen.current = { id: node.id, style }; }, [node.id, node.type, style]);
  const em = (css: string) => { const match = /^(-?[\d.]+)(em|px)?$/.exec(css); return match ? (match[2] === 'em' ? `${Math.round(Number(match[1]) * 1000) / 10}%` : match[1]) : css === 'normal' || !css ? '0%' : css; };
  const valign = authored(node, 'align-content');
  const vcurrent = valign === 'center' || valign === 'end' ? valign : 'start';
  const [more, setMore] = useState<DOMRect | null>(null);
  // A bound text style collapses family, weight, size, line and tracking into one row; Edit style shows them again, editing the style's tokens.
  const styles = textStyles(ctx.doc), applied = styleOf(node, ctx.doc);
  const [list, setList] = useState<DOMRect | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const expanded = !!applied && editing === node.id;
  const put: Put = (id, css) => { const token = expanded ? applied!.tokens[MEMBER_OF[id]] : undefined;
    if (token) void run({ name: 'setTokens', args: { set: { [token]: css } } }); else apply(() => write(id, css, ctx.nodes, ctx.facts)); };
  const unstyle = () => { setEditing(null); apply(() => detachStyle(node, applied!, ctx.doc, ctx.facts.computed?.[node.id])); };
  const actions = <>
    {styles.length > 0 && !applied && <Tooltip label="Text styles">
      <IconButton icon={Grid2x2} label="Text styles" pressed={!!list} aria-expanded={!!list} onClick={event => setList(list ? null : event.currentTarget.getBoundingClientRect())} />
    </Tooltip>}
    <Tooltip label="Text details">
      <IconButton icon={SlidersHorizontal} label="Text details" pressed={!!more} aria-expanded={!!more} onClick={event => setMore(more ? null : event.currentTarget.getBoundingClientRect())} />
    </Tooltip>
  </>;
  // A frame's Text section holds the inherited properties it authors; the minus removes them all (and with them the section).
  const frame = node.type === 'frame';
  return <Section title="Text" actions={actions} {...(frame ? { onRemove: () => apply(() => ({ ids: ctx.ids, remove: FRAME_TEXT })), removeLabel: 'Remove text styles' } : {})}>
    {more && <TextMore ctx={ctx} anchor={more} onClose={() => setMore(null)} />}
    {list && <Picker anchor={list} label="Text styles" onClose={() => setList(null)} onDetach={applied ? unstyle : undefined}
      rows={styles.map(item => ({ key: item.name, label: item.name, detail: styleDetail(ctx, item), checked: item.name === applied?.name }))}
      onPick={name => apply(() => applyStyle(node, styles.find(item => item.name === name)!, applied))} />}
    <div className="ins-grid">
      {applied && <div className="field field-row ins-field is-wide has-split ins-style">
        <button type="button" className="ins-style-main" aria-label={`Text style ${applied.name}`} aria-haspopup="dialog" aria-expanded={!!list}
          onClick={event => setList(list ? null : event.currentTarget.parentElement!.getBoundingClientRect())}>
          <Type size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />
          <span className="ins-row-name">{applied.name}</span>
          <span className="mono ins-row-value">{styleDetail(ctx, applied)}</span>
        </button>
        <Tooltip label="Edit style"><IconButton icon={Pencil} size={14} label="Edit style" pressed={expanded} onClick={() => setEditing(expanded ? null : node.id)} /></Tooltip>
        <Tooltip label="Detach style"><IconButton icon={Unlink} size={14} label="Detach style" onClick={unstyle} /></Tooltip>
      </div>}
      {(!applied || expanded) && <>
        <div className="is-wide"><FontFamily ctx={ctx} put={put} /></div>
        <FontWeight ctx={ctx} put={put} />
      </>}
      <Select label="Case" lead={CaseUpper} className="is-tight" value={title(transform)} dot={caseField.byAgent}
        items={() => ['none', 'uppercase', 'lowercase', 'capitalize'].map(value => choice(title(value), value === transform, () => apply(() => write('textTransform', value === 'none' ? '' : value, ctx.nodes, ctx.facts)), undefined, { preview: <TextSample text="ag" style={{ textTransform: value as 'none' }} /> }))} />
      {(!applied || expanded) && <div className="ins-thirds is-wide">
        <Num ctx={ctx} id="fontSize" lead={Type} property="font-size" label="Font size" min={1} onCommit={css => put('fontSize', css)} />
        <Num ctx={ctx} id="lineHeight" lead={Baseline} property="line-height" label="Line height" min={0} onCommit={css => put('lineHeight', css)}
          format={css => css === 'normal' ? 'Auto' : formatNumber(css)} parse={text => /^auto$/i.test(text.trim()) ? 'normal' : parseNumber(text)} />
        <Num ctx={ctx} id="letterSpacing" lead={BetweenVerticalStart} property="letter-spacing" label="Letter spacing" format={em} onCommit={css => put('letterSpacing', css)}
          parse={text => { const match = /^(-?[\d.]+)\s*(%|px|em)?$/.exec(text.trim()); return !match ? text : match[2] === 'px' ? `${match[1]}px` : match[2] === 'em' ? `${match[1]}em` : `${Number(match[1]) / 100}em`; }}
          stepBy={(css, delta) => { const match = /^(-?[\d.]+)(em|px)?$/.exec(css || '0em'); if (!match) return null; return match[2] === 'px' ? `${Math.round((Number(match[1]) + delta) * 100) / 100}px` : `${Math.round(Number(match[1]) * 100 + delta) / 100}em`; }} />
      </div>}
      <Segmented row label="Text align" value={current} onChange={value => apply(() => write('textAlign', value, ctx.nodes, ctx.facts))}
        options={[{ value: 'left', icon: AlignLeft, label: 'Align left' }, { value: 'center', icon: AlignCenter, label: 'Align centre' }, { value: 'right', icon: AlignRight, label: 'Align right' }, { value: 'justify', icon: AlignJustify, label: 'Justify' }]} />
      {!frame &&
      <Segmented row label="Vertical align" value={vcurrent} onChange={value => apply(() => write('verticalAlign', value === 'start' ? '' : value, ctx.nodes, ctx.facts))}
        options={[{ value: 'start', icon: ArrowUpToLine, label: 'Align top' }, { value: 'center', icon: FoldVertical, label: 'Align middle' }, { value: 'end', icon: ArrowDownToLine, label: 'Align bottom' }]} />}
      {/* A text-decoration the toggles cannot represent stays a CSS row; the toggles are then disabled rather than overwrite it. */}
      <ToggleGroup label="Text style" items={[
        { icon: Italic, label: 'Italic', pressed: italic, onClick: () => range ? toggleText('italic') : apply(() => write('fontStyle', italic ? '' : 'italic', ctx.nodes, ctx.facts)) },
        ...([['underline', Underline, 'Underline'], ['strike', Strikethrough, 'Strikethrough']] as const).map(([key, icon, label]) => ({ icon, label, pressed: !!lines?.[key], disabled: !lines,
          onClick: () => range ? toggleText(key) : lines && apply(() => writeDecoration(ctx.nodes, { ...lines, [key]: !lines[key] })) })),
      ]} />
      {!frame && <Checkbox label="Truncate" checked={truncated(node)} onChange={on => apply(() => writeTruncate(ctx.nodes, on))} />}
      {!frame && truncated(node) && <NumberField label="Lines" lead={TextWrap} value={String(clamped(node) || 1)} format={css => css}
        parse={text => /^[1-9]\d*$/.test(text.trim()) ? text.trim() : null} onCommit={css => apply(() => writeLines(ctx.nodes, Number(css)))} />}
    </div>
  </Section>;
}
