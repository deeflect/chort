import { z } from 'zod';
import type { Actor } from '../../shared/types.ts';
import type { Operation } from '../../shared/ops.ts';
import { ASSET_PATH, NOTE_MAX } from '../../shared/config.ts';
import { controlUniformName, MAX_SHADER_CONTROLS, MAX_SHADER_FRAGMENT_CHARS, MAX_SHADER_LAYERS, MAX_SHADER_PASSES, SCALE, SHADER_CONTROL_NAME, SHADER_HEX, SHADER_PRESET_KINDS, SHADER_RESERVED_UNIFORMS, SHADER_TOKEN, SPEED } from '../../shared/shader.ts';
import { isMotionList, MAX_MOTION_SECONDS, MAX_MOTIONS, MIN_MOTION_SECONDS, MOTION_EASES, MOTION_EFFECTS } from '../../shared/motion.ts';
import type { Motion, MotionEase, MotionEffect, Shader, ShaderControl, ShaderLayer } from '../../shared/types.ts';
import { stateName } from '../../shared/states.ts';
import { isSafeTokenValue, themeName, TOKEN_NAME } from '../../shared/tokens.ts';

const id = z.string().min(1).max(100);
const ids = z.array(id).min(1).max(10_000);
const attachments = z.array(z.object({ url: z.string().regex(ASSET_PATH), name: z.string().min(1).max(200) }).strict()).min(1).max(8).optional();
const commentText = z.string().max(100_000);
const hasCommentBody = (args: { text: string; attachments?: unknown[] }) => args.text.length > 0 || (args.attachments?.length ?? 0) > 0;
const styles = z.array(z.tuple([z.string().min(1).max(200), z.string().max(100_000)])).max(10_000);
const disabled = z.array(z.union([z.tuple([z.string().min(1).max(200), z.string().max(100_000)]), z.tuple([z.string().min(1).max(200), z.string().max(100_000), z.number().int().nonnegative()])])).max(10_000);
const video = z.object({ loop: z.boolean().optional(), muted: z.boolean().optional(), autoplay: z.boolean().optional() }).strict();
const shaderColor = z.string().refine(v => SHADER_HEX.test(v) || SHADER_TOKEN.test(v), 'Expected #RRGGBB[AA] hex or var(--token)');
const shaderDownsample = z.union([z.literal(0.25), z.literal(0.5), z.literal(1)]);
const shaderControlName = z.string().regex(SHADER_CONTROL_NAME).refine(name => !SHADER_RESERVED_UNIFORMS.has(controlUniformName(name)), 'Control name collides with a reserved shader uniform');
const shaderControl: z.ZodType<ShaderControl> = z.union([
  z.object({ name: shaderControlName, label: z.string().min(1).max(60).optional(), type: z.literal('float'), min: z.number().finite(), max: z.number().finite(), step: z.number().positive().finite().optional(), default: z.number().finite() }).strict()
    .refine(c => c.min < c.max && c.default >= c.min && c.default <= c.max, 'Float control requires min < max and default within [min, max]'),
  z.object({ name: shaderControlName, label: z.string().min(1).max(60).optional(), type: z.literal('color'), default: shaderColor }).strict(),
  z.object({ name: shaderControlName, label: z.string().min(1).max(60).optional(), type: z.literal('bool'), default: z.boolean() }).strict(),
  z.object({ name: shaderControlName, label: z.string().min(1).max(60).optional(), type: z.literal('vec2'), min: z.number().finite().optional(), max: z.number().finite().optional(), default: z.tuple([z.number().finite(), z.number().finite()]) }).strict()
    .refine(c => (c.min === undefined || c.max === undefined || c.min < c.max)
      && (c.min === undefined || (c.default[0] >= c.min && c.default[1] >= c.min))
      && (c.max === undefined || (c.default[0] <= c.max && c.default[1] <= c.max)), 'vec2 control requires min < max and default within [min, max]'),
]);
const shaderPass = z.object({ fragment: z.string().trim().min(1).max(MAX_SHADER_FRAGMENT_CHARS), downsample: shaderDownsample.optional(), feedback: z.boolean().optional() }).strict();
const shaderParamValue = z.union([z.number().finite(), z.boolean(), shaderColor, z.tuple([z.number().finite(), z.number().finite()])]);
const shaderParams = z.record(shaderControlName, shaderParamValue)
  .refine(p => {
    const keys = Object.keys(p);
    return keys.length <= MAX_SHADER_CONTROLS && new Set(keys.map(controlUniformName)).size === keys.length;
  }, `At most ${MAX_SHADER_CONTROLS} unique shader params`);
const shaderPresetLayer = z.object({
  kind: z.enum(SHADER_PRESET_KINDS),
  name: z.string().min(1).max(80).optional(),
  enabled: z.boolean().optional(),
  colors: z.array(shaderColor).min(2).max(4),
  speed: z.number().min(SPEED[0]).max(SPEED[1]),
  scale: z.number().min(SCALE[0]).max(SCALE[1]),
  params: shaderParams.optional(),
  downsample: shaderDownsample.optional(),
}).strict();
const shaderCustomLayer = z.object({
  kind: z.literal('custom'),
  name: z.string().min(1).max(80).optional(),
  enabled: z.boolean().optional(),
  colors: z.array(shaderColor).min(2).max(4),
  speed: z.number().min(SPEED[0]).max(SPEED[1]),
  scale: z.number().min(SCALE[0]).max(SCALE[1]),
  passes: z.array(shaderPass).min(1).max(MAX_SHADER_PASSES),
  controls: z.array(shaderControl).max(MAX_SHADER_CONTROLS).refine(list => new Set(list.map(c => controlUniformName(c.name))).size === list.length, 'Duplicate control uniform name').optional(),
  params: shaderParams.optional(),
  downsample: shaderDownsample.optional(),
}).strict();
export const shaderLayerSchema: z.ZodType<ShaderLayer> = z.union([shaderPresetLayer, shaderCustomLayer]);
export const shaderSchema: z.ZodType<Shader> = z.union([
  shaderLayerSchema,
  z.object({ kind: z.literal('stack'), layers: z.array(shaderLayerSchema).min(1).max(MAX_SHADER_LAYERS) }).strict(),
]);
const shader = shaderSchema;
const motion: z.ZodType<Motion[]> = z.array(z.object({ effect: z.enum(Object.keys(MOTION_EFFECTS) as [MotionEffect]), control: z.string().regex(SHADER_CONTROL_NAME).optional(), from: z.number().finite().optional(),
  start: z.number().min(0).max(MAX_MOTION_SECONDS), duration: z.number().min(MIN_MOTION_SECONDS).max(MAX_MOTION_SECONDS), ease: z.enum(Object.keys(MOTION_EASES) as [MotionEase]) }).strict()
  .refine(item => item.start + item.duration <= MAX_MOTION_SECONDS + 1e-6, `A move must end within ${MAX_MOTION_SECONDS} seconds`)
  .refine(item => item.effect === 'control' ? item.control !== undefined && item.from !== undefined : item.control === undefined && item.from === undefined, 'control and from go with effect "control", which needs both')).min(1).max(MAX_MOTIONS);
const px = z.number().int().min(0).max(10_000);
const guides = z.array(z.object({ axis: z.enum(['x', 'y']), at: z.number().int().min(-1e6).max(1e6) }).strict()).max(1000);
const grids = z.array(z.union([z.object({ kind: z.enum(['columns', 'rows']), count: z.number().int().min(1).max(1000), gutter: px, margin: px }).strict(), z.object({ kind: z.literal('grid'), size: z.number().int().min(1).max(10_000) }).strict()])).max(20);
const state = z.string().refine(stateName, 'State names are lowercase letters, digits and dashes, start with a letter, at most 32 characters, and not "default"');
const theme = z.string().refine(themeName, 'Theme names are lowercase letters, digits and dashes, start with a letter, at most 32 characters, and not "default"');
const tokenName = z.string().regex(TOKEN_NAME);
const tokenValue = z.string().refine(isSafeTokenValue, 'Invalid token declaration');
const states = z.record(state, styles);
type InputNode = { type: 'frame' | 'text' | 'svg' | 'image' | 'video'; name: string; styles: [string, string][]; off?: [string, string, number?][]; id?: string; tag?: string; text?: string; svg?: string; src?: string; depthSrc?: string; alt?: string; inputType?: string; placeholder?: string; video?: z.infer<typeof video>; shader?: z.infer<typeof shader>; motion?: Motion[]; guides?: z.infer<typeof guides>; grids?: z.infer<typeof grids>; source?: string; over?: string[]; states?: Record<string, [string, string][]>; state?: string; theme?: string; layoutSet?: string; children?: InputNode[] };
const node: z.ZodType<InputNode> = z.lazy(() => z.object({ type: z.enum(['frame', 'text', 'svg', 'image', 'video']), name: z.string(), styles, off: disabled.optional(), id: id.optional(), tag: z.string().optional(), text: z.string().optional(), svg: z.string().optional(), src: z.string().optional(), depthSrc: z.string().regex(ASSET_PATH).optional(), alt: z.string().optional(), inputType: z.string().optional(), placeholder: z.string().optional(), video: video.optional(), shader: shader.optional(), motion: motion.optional(), guides: guides.min(1).optional(), grids: grids.min(1).optional(), source: id.optional(), over: z.array(z.string().min(1).max(200)).optional(), states: states.optional(), state: state.optional(), theme: theme.optional(), layoutSet: z.uuid().optional(), children: z.array(node).optional() }).strict()
  .refine(item => item.motion === undefined || isMotionList(item.type, item.motion), 'Motion does not work on this node type'));
const schemas = {
  insertNodes: z.object({ parent: id, nodes: z.array(node).min(1), before: id.optional() }).strict(),
  replaceNodes: z.object({ target: id, nodes: z.array(node) }).strict(),
  removeNodes: z.object({ ids }).strict(),
  moveNodes: z.object({ ids, parent: id, before: id.optional() }).strict(),
  duplicateNodes: z.object({ ids, parent: id.optional(), before: id.optional(), styles: z.array(z.object({ set: styles.optional(), remove: z.array(z.string()).optional() }).strict()).optional() }).strict(),
  lockNodes: z.object({ ids, locked: z.boolean() }).strict(),
  groupNodes: z.object({ ids, name: z.string().min(1).max(1_000), styles, updates: z.array(z.object({ id, set: styles.optional(), remove: z.array(z.string()).optional() }).strict()).optional() }).strict(),
  setStyles: z.object({ ids: ids.optional(), set: styles.optional(), remove: z.array(z.string()).optional(), off: disabled.optional(), updates: z.array(z.object({ id, set: styles.optional(), remove: z.array(z.string()).optional(), off: disabled.optional() }).strict()).optional(), state: state.optional() }).strict()
    .refine(args => args.state === undefined || args.off === undefined && !args.updates?.some(update => update.off !== undefined), 'off cannot be combined with state'),
  setText: z.object({ id, text: z.string().max(1_000_000) }).strict(),
  setSvg: z.object({ id, svg: z.string().max(1_000_000) }).strict(),
  setImage: z.object({ updates: z.array(z.object({ id, src: z.string().min(1).max(100_000), alt: z.string().max(10_000).optional() }).strict()).min(1).max(10_000) }).strict(),
  setDepth: z.object({ id, depthSrc: z.string().regex(ASSET_PATH).nullable() }).strict(),
  setVideo: z.object({ ids, video }).strict(),
  setShader: z.object({ ids, shader: shader.nullable() }).strict(),
  setMotion: z.object({ ids, motion: motion.nullable() }).strict(),
  renameNodes: z.object({ ids, name: z.string().min(1).max(1_000) }).strict(),
  setComponentProperty: z.object({ id, name: z.string().trim().min(1).max(100).nullable() }).strict(),
  createComponent: z.object({ id }).strict(),
  insertInstance: z.object({ component: id, parent: id, before: id.optional(), styles: z.object({ set: styles.optional(), remove: z.array(z.string()).optional() }).strict().optional() }).strict(),
  detachInstance: z.object({ ids }).strict(),
  editStates: z.object({ id, add: z.array(state).max(100).optional(), remove: z.array(state).max(100).optional() }).strict(),
  pickState: z.object({ ids, state: state.nullable() }).strict(),
  resetOverrides: z.object({ id, keys: z.array(z.string().min(1).max(200)).min(1).optional(), deep: z.boolean().optional() }).strict(),
  setTokens: z.object({ createOnly: z.boolean().optional(), set: z.record(tokenName, tokenValue).optional(), remove: z.array(z.string()).optional(), rename: z.record(z.string(), tokenName).optional(), meta: z.record(z.string(), z.object({ type: z.string().optional(), description: z.string().optional() })).optional(), themes: z.record(theme, z.record(tokenName, tokenValue.nullable()).nullable()).optional() }).strict(),
  setTheme: z.object({ ids, theme: theme.nullable() }).strict(),
  addPage: z.object({ name: z.string().min(1), background: z.string().optional(), icon: z.string().optional() }).strict(),
  updatePage: z.object({ id, name: z.string().min(1).optional(), background: z.string().optional(), icon: z.string().nullable().optional() }).strict(),
  removePage: z.object({ id }).strict(),
  duplicatePage: z.object({ id }).strict(),
  arrangePages: z.object({ order: z.array(z.union([id, z.object({ type: z.literal('divider') }).strict()])), removeDividerIds: z.array(id).optional() }).strict(),
  moveToPage: z.object({ ids, page: id }).strict(),
  setNote: z.object({ id, note: z.string().trim().max(NOTE_MAX) }).strict(),
  setGuides: z.object({ id, guides }).strict(),
  setGrids: z.object({ id, grids }).strict(),
  setBrief: z.object({ brief: z.string().max(16_000) }).strict(),
  setThumbnail: z.object({ nodeId: id.nullable() }).strict(),
  setExports: z.object({ id, exports: z.array(z.object({ format: z.enum(['png', 'jpg', 'webp', 'pdf', 'svg', 'mp4', 'webm', 'handoff']), scale: z.string().regex(/^\d+(\.\d+)?[xwhp]$/), seconds: z.number().min(1).max(60).optional() }).strict()) }).strict(),
  addComment: z.object({ nodeId: id, offset: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(), region: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().positive().finite(), height: z.number().positive().finite() }).strict().optional(), text: commentText, attachments }).strict().refine(hasCommentBody, 'Comment needs text or an image'),
  replyComment: z.object({ id, text: commentText, attachments }).strict().refine(hasCommentBody, 'Comment needs text or an image'),
  setCommentStatus: z.object({ id, status: z.enum(['open', 'resolved']) }).strict(),
  deleteComment: z.object({ id }).strict(),
} as const;

const MAX_NODE_DEPTH = 64;
const MAX_NODE_COUNT = 20_000;

function checkNodeTree(raw: unknown, budget: { count: number }): void {
  if (!Array.isArray(raw)) return;
  const stack: { item: unknown; depth: number }[] = [];
  for (let i = raw.length - 1; i >= 0; i--) stack.push({ item: raw[i], depth: 1 });
  while (stack.length) {
    const { item, depth } = stack.pop()!;
    if (depth > MAX_NODE_DEPTH) throw Error(`Node tree exceeds maximum depth of ${MAX_NODE_DEPTH}`);
    if (++budget.count > MAX_NODE_COUNT) throw Error(`Node tree exceeds maximum of ${MAX_NODE_COUNT} nodes`);
    if (item && typeof item === 'object' && Array.isArray((item as { children?: unknown }).children)) {
      const children = (item as { children: unknown[] }).children;
      for (let i = children.length - 1; i >= 0; i--) stack.push({ item: children[i], depth: depth + 1 });
    }
  }
}

function parseOne(name: string, args: unknown, actor: Actor, at: string, budget: { count: number }): Operation {
  if (name === 'batch') {
    const { operations } = z.object({ operations: z.array(z.object({ name: z.string(), args: z.unknown() }).strict()).min(1).max(100) }).strict().parse(args);
    return { name, args: { operations: operations.map(item => { if (item.name === 'batch') throw Error('Nested batch'); return parseOne(item.name, item.args, actor, at, budget); }) } };
  }
  if (!Object.hasOwn(schemas, name)) throw Error(`Unknown operation: ${name}`);
  if ((name === 'insertNodes' || name === 'replaceNodes') && args && typeof args === 'object') checkNodeTree((args as { nodes?: unknown }).nodes, budget);
  const parsed = schemas[name as keyof typeof schemas].parse(args);
  if (name === 'addComment' || name === 'replyComment') return { name, args: { ...parsed, author: actor, at } } as Operation;
  if (name === 'setCommentStatus') return { name, args: { ...parsed, actor } } as Operation;
  return { name, args: parsed } as Operation;
}

export function parseOperation(name: string, args: unknown, actor: Actor, at = new Date().toISOString()): Operation {
  return parseOne(name, args, actor, at, { count: 0 });
}
