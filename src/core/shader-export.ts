import type { Doc, Node, Shader, ShaderControl, ShaderDownsample, ShaderLayer, ShaderPresetKind } from '../shared/types.ts';
import {
  controlUniformName,
  SHADER_PRESETS,
  SHADER_TOKEN,
  shaderControls,
  shaderLayers,
} from '../shared/shader.ts';
import {
  BASE_PRELUDE,
  buildFragmentSource,
  isRawGlsl,
  passesOf,
  POSTLUDE,
  VERTEX_SOURCE,
} from '../shared/shader-programs.ts';

export type FlattenedStageRef = {
  layerIndex: number;
  passIndex: number;
  prefix: string;
  controls: ShaderControl[];
};

export type ExportCompiledPass = {
  source: string;
  body: string;
  merged: boolean;
  raw: boolean;
  downsample: ShaderDownsample;
  feedback: boolean;
  layerStart: boolean;
  stages: FlattenedStageRef[];
};

export type FlattenedShader = {
  passes: ExportCompiledPass[];
  originalPasses: number;
  flattenedPasses: number;
  savedPasses: number;
};

type RawStep = {
  layerIndex: number;
  passIndex: number;
  layerStart: boolean;
  layer: ShaderLayer;
  fragment: string;
  controls: ShaderControl[];
  downsample: ShaderDownsample;
  feedback: boolean;
  raw: boolean;
  needsBelow: boolean;
};

const GLSL_KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return', 'discard',
  'struct', 'void', 'bool', 'int', 'uint', 'float', 'double',
  'vec2', 'vec3', 'vec4', 'ivec2', 'ivec3', 'ivec4', 'uvec2', 'uvec3', 'uvec4', 'bvec2', 'bvec3', 'bvec4',
  'mat2', 'mat3', 'mat4', 'mat2x2', 'mat2x3', 'mat2x4', 'mat3x2', 'mat3x3', 'mat3x4', 'mat4x2', 'mat4x3', 'mat4x4',
  'const', 'in', 'out', 'inout', 'uniform', 'precision', 'highp', 'mediump', 'lowp', 'flat', 'smooth', 'centroid',
  'true', 'false',
]);

const PRELUDE_BUILTINS = new Set([
  'hash', 'noise', 'fbm', 'col', 'ramp', 'srgb', 'toLinear',
  'sampleMapped', 'sampleTex', 'sampleOrig', 'samplePrev', 'sampleDepth', 'sampleNormal', 'baseSample',
]);

const GLSL_TYPE = '(?:void|bool|int|uint|float|vec[234]|ivec[234]|uvec[234]|bvec[234]|mat[234](?:x[234])?|[A-Za-z_][A-Za-z0-9_]*)';

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, '');
}

type CallSite = { fn: string; start: number; end: number; arg: string; inLoop: boolean };

function findSamplerCalls(clean: string, names: Set<string>): CallSite[] {
  const sites: CallSite[] = [];
  const loopDepths: number[] = [];
  let braceDepth = 0;
  let pendingLoop = false;
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '{') {
      braceDepth++;
      if (pendingLoop) { loopDepths.push(braceDepth); pendingLoop = false; }
      i++;
      continue;
    }
    if (ch === '}') {
      if (loopDepths.length && loopDepths[loopDepths.length - 1] === braceDepth) loopDepths.pop();
      braceDepth = Math.max(0, braceDepth - 1);
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < clean.length && /[A-Za-z0-9_]/.test(clean[i])) i++;
      const ident = clean.slice(start, i);
      if (ident === 'for' || ident === 'while') {
        // Skip header parens so we catch the loop body brace.
        let j = i;
        while (j < clean.length && /\s/.test(clean[j])) j++;
        if (clean[j] === '(') {
          let p = 1;
          j++;
          while (j < clean.length && p > 0) {
            if (clean[j] === '(') p++;
            else if (clean[j] === ')') p--;
            j++;
          }
          i = j;
        }
        pendingLoop = true;
        continue;
      }
      if (names.has(ident) && (start === 0 || clean[start - 1] !== '.')) {
        let j = i;
        while (j < clean.length && /\s/.test(clean[j])) j++;
        if (clean[j] === '(') {
          const argStart = j + 1;
          let p = 1;
          j++;
          while (j < clean.length && p > 0) {
            if (clean[j] === '(') p++;
            else if (clean[j] === ')') p--;
            j++;
          }
          if (p === 0) {
            sites.push({ fn: ident, start, end: j, arg: clean.slice(argStart, j - 1).trim(), inLoop: loopDepths.length > 0 || pendingLoop });
            i = j;
            continue;
          }
        }
      }
      continue;
    }
    if (ch === ';') pendingLoop = false;
    i++;
  }
  return sites;
}

// Collects every top-level (brace depth 0) identifier declared by a pass so merged stages never collide.
function collectTopLevelIdentifiers(clean: string): Set<string> {
  const names = new Set<string>();
  let depth = 0;
  let stmtStart = 0;
  const recordDecl = (stmt: string) => {
    const trimmed = stmt.trim();
    if (!trimmed) return;
    const structMatch = /^struct\s+([A-Za-z_][A-Za-z0-9_]*)\b/.exec(trimmed);
    if (structMatch) { names.add(structMatch[1]); return; }
    // Function declaration/definition: `<type> <name>(`
    const fnMatch = new RegExp(`^(?:(?:highp|mediump|lowp)\\s+)?${GLSL_TYPE}\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*\\(`).exec(trimmed);
    if (fnMatch && !GLSL_KEYWORDS.has(fnMatch[1])) { names.add(fnMatch[1]); return; }
    // Top-level variable / const (including comma-separated lists like `const float A = 1.0, B = 2.0;`).
    const varMatch = new RegExp(`^(?:const\\s+)?(?:(?:highp|mediump|lowp)\\s+)?${GLSL_TYPE}\\s+([\\s\\S]+)$`).exec(trimmed);
    if (!varMatch) return;
    const rest = varMatch[1];
    // Split on top-level commas (outside parens/brackets).
    let p = 0, b = 0, segStart = 0;
    for (let i = 0; i <= rest.length; i++) {
      const c = rest[i];
      if (c === '(') p++;
      else if (c === ')') p--;
      else if (c === '[') b++;
      else if (c === ']') b--;
      else if ((c === ',' || i === rest.length) && p === 0 && b === 0) {
        const piece = rest.slice(segStart, i).trim();
        const id = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(piece)?.[1];
        if (id && !GLSL_KEYWORDS.has(id)) names.add(id);
        segStart = i + 1;
      }
    }
  };
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (c === '{') {
      if (depth === 0) recordDecl(clean.slice(stmtStart, i));
      depth++;
    } else if (c === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) stmtStart = i + 1;
    } else if (c === ';' && depth === 0) {
      recordDecl(clean.slice(stmtStart, i));
      stmtStart = i + 1;
    }
  }
  return names;
}

function replaceIdentifiers(src: string, map: Map<string, string>): string {
  if (!map.size) return src;
  return src.replace(/(^|[^A-Za-z0-9_.])([A-Za-z_][A-Za-z0-9_]*)\b/g, (full, before: string, id: string) => {
    const next = map.get(id);
    return next ? `${before}${next}` : full;
  });
}

type InlineMode = 'point' | 'warp' | false;

const SHADE_SIG_RE = /vec4\s+shade\s*\(\s*(?:(?:in|const|highp|mediump|lowp)\s+)*vec2\s+([A-Za-z_][A-Za-z0-9_]*)\s*,\s*(?:(?:in|const|highp|mediump|lowp)\s+)*vec2\s+([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*\{/;

function shadeBodyRange(clean: string): { start: number; end: number; uvName: string; qName: string } | null {
  const m = SHADE_SIG_RE.exec(clean);
  if (!m) return null;
  const openBrace = m.index + m[0].length - 1;
  let depth = 1, i = openBrace + 1;
  while (i < clean.length && depth > 0) {
    if (clean[i] === '{') depth++;
    else if (clean[i] === '}') depth--;
    i++;
  }
  return depth === 0 ? { start: openBrace + 1, end: i - 1, uvName: m[1], qName: m[2] } : null;
}

function hasStructFieldCollision(clean: string, topIds: Set<string>): boolean {
  const re = /\bstruct\s+[A-Za-z_][A-Za-z0-9_]*\s*\{([^}]*)\}/g;
  for (const m of clean.matchAll(re)) {
    for (const stmt of m[1].split(';')) {
      const field = /\b([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\])?\s*$/.exec(stmt.trim())?.[1];
      if (field && topIds.has(field)) return true;
    }
  }
  return false;
}

function canInlineInto(prevStageCount: number, next: RawStep): InlineMode {
  if (next.raw || next.feedback) return false;
  if (/^\s*#/m.test(next.fragment)) return false;
  const clean = stripGlslComments(next.fragment);
  const topIds = collectTopLevelIdentifiers(clean);
  if (hasStructFieldCollision(clean, topIds)) return false;
  const range = shadeBodyRange(clean);
  if (!range) return false;
  // Direct references to u_tex (or u_orig when starting a new layer) require an actual FBO texture.
  if (/\bu_tex\b/.test(clean) || /\bu_tex_size\b/.test(clean) || /\bu_tex_rect\b/.test(clean)) return false;
  if (next.layerStart && (/\bu_orig\b/.test(clean) || /\bu_orig_rect\b/.test(clean))) return false;
  const targets = next.layerStart ? new Set(['sampleTex', 'sampleOrig', 'baseSample']) : new Set(['sampleTex']);
  // Bail out if a for/while header itself calls a target sampler.
  const targetRe = new RegExp(`\\b(?:${[...targets].join('|')})\\s*\\(`);
  for (const m of clean.matchAll(/\b(?:for|while)\s*\(/g)) {
    let j = m.index! + m[0].length, p = 1;
    while (j < clean.length && p > 0) { if (clean[j] === '(') p++; else if (clean[j] === ')') p--; j++; }
    if (targetRe.test(clean.slice(m.index! + m[0].length, j - 1))) return false;
  }
  const calls = findSamplerCalls(clean, targets);
  // Bail out if any call has a nested target sampler inside its argument.
  if (calls.some(call => targetRe.test(call.arg))) return false;
  if (!calls.length) return 'point';
  const uvMutated = new RegExp(`\\b${range.uvName}(?:\\.[xyrgst]+)?\\s*(?:[+\\-*/]?=(?!=)|\\+\\+|--)`).test(clean.slice(range.start, range.end));
  const allInsideShade = calls.every(call => call.start >= range.start && call.end <= range.end);
  if (allInsideShade && !uvMutated && calls.every(call => call.arg === range.uvName)) return 'point';
  // Allow UV-warped inlining only when prev is a single stage and next makes at most 2 non-loop taps.
  if (prevStageCount === 1 && calls.length <= 2 && calls.every(call => !call.inLoop)) return 'warp';
  return false;
}

function rewriteStage(step: RawStep, stageIndex: number, prevPrefix: string | null, mode: InlineMode): { decls: string; code: string; prefix: string } {
  const prefix = `s${stageIndex}_`;
  const safeId = (id: string) => id.startsWith('_') ? `x${id}` : id;
  const clean = stripGlslComments(step.fragment);
  const topIds = collectTopLevelIdentifiers(clean);
  const rename = new Map<string, string>();
  for (const id of topIds) {
    if (!PRELUDE_BUILTINS.has(id) || id === 'shade') rename.set(id, `${prefix}${safeId(id)}`);
  }
  // Stage-scoped built-in uniforms & palette helpers so every merged layer keeps live token colors, speed, scale, and controls.
  rename.set('u_colors', `u_${prefix}colors`);
  rename.set('u_count', `u_${prefix}count`);
  rename.set('u_scale', `u_${prefix}scale`);
  rename.set('u_time', `u_${prefix}time`);
  rename.set('u_pass', `u_${prefix}pass`);
  rename.set('col', `${prefix}col`);
  rename.set('ramp', `${prefix}ramp`);
  for (const c of step.controls) rename.set(controlUniformName(c.name), `u_${prefix}${safeId(c.name)}`);

  let body = clean;
  if (prevPrefix) {
    const targets = step.layerStart ? new Set(['sampleTex', 'sampleOrig', 'baseSample']) : new Set(['sampleTex']);
    const calls = findSamplerCalls(body, targets);
    if (mode === 'point') {
      // Rewrite calls right-to-left to preserve indices.
      for (let i = calls.length - 1; i >= 0; i--) {
        const call = calls[i];
        body = body.slice(0, call.start) + `${prefix}in` + body.slice(call.end);
      }
    } else if (mode === 'warp') {
      for (let i = calls.length - 1; i >= 0; i--) {
        const call = calls[i];
        body = body.slice(0, call.start) + `${prevPrefix}shade((${call.arg}), chort_uvq(${call.arg}))` + body.slice(call.end);
      }
    }
    body = body.replace(/\bu_has_tex\b/g, '1');
    if (step.layerStart) body = body.replace(/\bu_has_orig\b/g, '1');
  }

  let rewritten = replaceIdentifiers(body, rename);
  if (prevPrefix && mode === 'point') {
    // Hoist the single upstream evaluation to the top of this stage's shade() body (supporting qualifiers).
    const shadeRe = new RegExp(`vec4\\s+${prefix}shade\\s*\\(\\s*(?:(?:in|const|highp|mediump|lowp)\\s+)*vec2\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*,\\s*(?:(?:in|const|highp|mediump|lowp)\\s+)*vec2\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*\\)\\s*\\{`);
    rewritten = rewritten.replace(shadeRe, (match, uvName: string, qName: string) =>
      `${match}\n  vec4 ${prefix}in = ${prevPrefix}shade(${uvName}, ${qName});`);
  }

  const controlDecls = step.controls.map(c => {
    const u = `u_${prefix}${safeId(c.name)}`;
    if (c.type === 'float') return `uniform float ${u};`;
    if (c.type === 'color') return `uniform vec4 ${u};`;
    if (c.type === 'bool') return `uniform bool ${u};`;
    return `uniform vec2 ${u};`;
  }).join('\n');

  const decls = [
    `uniform vec4 u_${prefix}colors[4];`,
    `uniform int u_${prefix}count;`,
    `uniform float u_${prefix}scale;`,
    `uniform float u_${prefix}time;`,
    `uniform int u_${prefix}pass;`,
    ...(controlDecls ? [controlDecls] : []),
    `vec4 ${prefix}col(int i) { if (i <= 0) return u_${prefix}colors[0]; if (i == 1) return u_${prefix}colors[1]; if (i == 2) return u_${prefix}colors[2]; return u_${prefix}colors[3]; }`,
    `vec4 ${prefix}ramp(float t, int first) { float n = float(u_${prefix}count - 1 - first); if (n < 0.5) return ${prefix}col(first); float x = clamp(t, 0.0, 1.0) * n, i = min(floor(x), n - 1.0); return mix(${prefix}col(first + int(i)), ${prefix}col(first + int(i) + 1), x - i); }`,
  ].join('\n');

  return { decls, code: rewritten, prefix };
}

function buildMergedPass(group: { steps: RawStep[]; modes: InlineMode[] }): ExportCompiledPass {
  const first = group.steps[0];
  if (group.steps.length === 1) {
    const built = buildFragmentSource(first.fragment, first.controls);
    return {
      source: built.source,
      body: built.raw ? built.source : stripGlslComments(first.fragment).trim(),
      merged: false,
      raw: built.raw,
      downsample: first.downsample,
      feedback: first.feedback,
      layerStart: first.layerStart,
      stages: [{ layerIndex: first.layerIndex, passIndex: first.passIndex, prefix: '', controls: first.controls }],
    };
  }
  const inner: string[] = [
    'vec2 chort_uvq(vec2 u) { return (u - 0.5) * u_resolution / min(u_resolution.x, u_resolution.y); }',
  ];
  const stages: FlattenedStageRef[] = [];
  let prevPrefix: string | null = null;
  for (let i = 0; i < group.steps.length; i++) {
    const step = group.steps[i];
    const mode = group.modes[i];
    const { decls, code, prefix } = rewriteStage(step, i, prevPrefix, mode);
    inner.push(decls, code);
    stages.push({ layerIndex: step.layerIndex, passIndex: step.passIndex, prefix, controls: step.controls });
    prevPrefix = prefix;
  }
  inner.push(`vec4 shade(vec2 uv, vec2 q) { return ${prevPrefix}shade(uv, q); }`);
  const body = inner.join('\n');
  return {
    source: `${BASE_PRELUDE}\n${body}\n${POSTLUDE}`,
    body,
    merged: true,
    raw: false,
    downsample: first.downsample,
    feedback: false,
    layerStart: first.layerStart,
    stages,
  };
}

// Flattens compatible adjacent non-feedback passes/layers into merged single-pass GLSL ES 3.00 programs.
export function flattenShader(shader: Shader, enableFlatten = true): FlattenedShader {
  const activeLayers = shaderLayers(shader).filter(l => l.enabled !== false);
  const rawSteps: RawStep[] = [];
  for (let li = 0; li < activeLayers.length; li++) {
    const layer = activeLayers[li];
    const controls = shaderControls(layer);
    const passes = passesOf(layer);
    for (let pi = 0; pi < passes.length; pi++) {
      const pass = passes[pi];
      rawSteps.push({
        layerIndex: li,
        passIndex: pi,
        layerStart: pi === 0,
        layer,
        fragment: pass.fragment,
        controls,
        downsample: pass.downsample ?? layer.downsample ?? 1,
        feedback: Boolean(pass.feedback),
        raw: isRawGlsl(pass.fragment),
        // A later pass of this layer still samples the layer below, so that layer needs its own texture.
        needsBelow: pi === 0 && passes.slice(1).some(p => /\b(?:baseSample|sampleOrig|u_orig|u_has_orig)\b/.test(p.fragment)),
      });
    }
  }
  if (!rawSteps.length) return { passes: [], originalPasses: 0, flattenedPasses: 0, savedPasses: 0 };

  const groups: { steps: RawStep[]; modes: InlineMode[] }[] = [];
  for (const step of rawSteps) {
    const prev = groups.at(-1);
    const prevLast = prev?.steps.at(-1);
    const canChain = enableFlatten && prev && prevLast && !step.needsBelow
      && !prevLast.raw && !prevLast.feedback && !/^\s*#/m.test(prevLast.fragment)
      && prevLast.downsample === step.downsample;
    const mode = canChain ? canInlineInto(prev.steps.length, step) : false;
    if (mode && prev) {
      prev.steps.push(step);
      prev.modes.push(mode);
    } else {
      groups.push({ steps: [step], modes: [false] });
    }
  }

  const passes = groups.map(buildMergedPass);
  return {
    passes,
    originalPasses: rawSteps.length,
    flattenedPasses: passes.length,
    savedPasses: rawSteps.length - passes.length,
  };
}

export function collectSubtreeShaders(doc: Doc, rootId: string): { nodeId: string; shader: Shader }[] {
  const byParent = new Map<string, Node[]>();
  for (const node of Object.values(doc.nodes)) {
    const list = byParent.get(node.parent) ?? [];
    list.push(node);
    byParent.set(node.parent, list);
  }
  const out: { nodeId: string; shader: Shader }[] = [];
  const walk = (id: string) => {
    const node = doc.nodes[id];
    if (!node) return;
    if (node.shader && (node.type === 'frame' || node.type === 'image' || node.type === 'video')) {
      out.push({ nodeId: node.id, shader: node.shader });
    }
    for (const child of byParent.get(id) ?? []) walk(child.id);
  };
  walk(rootId);
  return out;
}

export type ShaderExportSummary = {
  count: number;
  presets: ShaderPresetKind[];
  custom: number;
  originalPasses: number;
  flattenedPasses: number;
  savedPasses: number;
  runtime: string;
};

export function summarizeExportShaders(shaders: Shader[], runtime = 'chort-shaders.js', flatten = true): ShaderExportSummary {
  const presets = new Set<ShaderPresetKind>();
  let custom = 0, originalPasses = 0, flattenedPasses = 0;
  for (const shader of shaders) {
    for (const layer of shaderLayers(shader)) {
      if (layer.enabled === false) continue;
      if (layer.kind === 'custom') custom++;
      else presets.add(layer.kind);
    }
    const flat = flattenShader(shader, flatten);
    originalPasses += flat.originalPasses;
    flattenedPasses += flat.flattenedPasses;
  }
  return {
    count: shaders.length,
    presets: [...presets],
    custom,
    originalPasses,
    flattenedPasses,
    savedPasses: originalPasses - flattenedPasses,
    runtime,
  };
}

export const PORTABLE_RUNTIME_DTS = `// MIT License — Chort Portable WebGL2 Shader Runtime
export interface MountOptions {
  /** Freeze animation at a still frame when prefers-reduced-motion: reduce is active (default: true). */
  respectReducedMotion?: boolean;
  /** Time in seconds used when reduced motion freezes animation (default: 0). */
  reducedMotionTime?: number;
  /** Maximum devicePixelRatio cap for backing canvases (default: 2). */
  maxDpr?: number;
  /** Enable pointer tracking for u_mouse (default: true). */
  interactive?: boolean;
  /** Override backing canvas resolution cap in pixels (default: 2048). */
  maxSize?: number;
}

/** Mounts WebGL2 shaders on every [data-shader] element inside root (defaults to document). Returns a cleanup function. */
export function mountShaders(root?: ParentNode | null, options?: MountOptions): () => void;

/** Mounts a single WebGL2 shader on el (reads data-shader when shader is omitted). Returns a cleanup function. */
export function mountShader(el: HTMLElement, shader?: Record<string, unknown>, options?: MountOptions): () => void;

/** Updates uniform control params on a mounted shader element at 60 fps without remounting. */
export function setShaderParams(el: HTMLElement, params: Record<string, unknown>, layerIndex?: number): void;

/** Tears down all mounted shaders and releases the shared WebGL2 context. */
export function destroyShaders(): void;
`;

function hashPlan(s: string): string {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
  }
  return `${(a >>> 0).toString(36)}_${(b >>> 0).toString(36)}`;
}

export function shaderPlanKey(layers: ShaderLayer[]): string {
  return hashPlan(layers.map(l => {
    const ds = l.downsample ?? 1;
    if (l.kind === 'custom') {
      const passes = (l.passes ?? []).map(p => `${p.downsample ?? ds}:${p.feedback ? 1 : 0}:${p.fragment}`).join('\x1e');
      const ctrls = (l.controls ?? []).map(c => `${c.name}:${c.type}`).join(',');
      return `custom@${ctrls}@${passes}`;
    }
    return `${l.kind}@${ds}`;
  }).join('\x1d'));
}

function shakeGlslTopLevel(src: string): string {
  const clean = stripGlslComments(src);
  const chunks: { text: string; defs: Set<string> }[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && !/^\s*struct\b/.test(clean.slice(start, i))) {
        const text = clean.slice(start, i + 1).trim();
        if (text) chunks.push({ text, defs: collectTopLevelIdentifiers(text) });
        start = i + 1;
      }
    } else if (c === ';' && depth === 0) {
      const text = clean.slice(start, i + 1).trim();
      if (text) chunks.push({ text, defs: collectTopLevelIdentifiers(text) });
      start = i + 1;
    }
  }
  const tail = clean.slice(start).trim();
  if (tail) chunks.push({ text: tail, defs: collectTopLevelIdentifiers(tail) });
  if (chunks.length <= 1) return clean;
  const keep = new Set<number>();
  for (let i = 0; i < chunks.length; i++) {
    if (!chunks[i].defs.size || chunks[i].defs.has('shade') || chunks[i].defs.has('main') || chunks[i].text.startsWith('#')) keep.add(i);
  }
  let changed = true;
  while (changed) {
    changed = false;
    const activeSrc = [...keep].map(i => chunks[i].text).join('\n');
    for (let i = 0; i < chunks.length; i++) {
      if (keep.has(i)) continue;
      for (const id of chunks[i].defs) {
        if (new RegExp(`\\b${id}\\b`).test(activeSrc)) { keep.add(i); changed = true; break; }
      }
    }
  }
  return chunks.filter((_, i) => keep.has(i)).map(c => c.text).join('\n');
}

function compactGlsl(src: string): string {
  const lines: { text: string; directive: boolean }[] = [];
  let inDirective = false;
  for (const raw of stripGlslComments(src).split('\n')) {
    const t = raw.trim();
    if (!t) { inDirective = false; continue; }
    const directive: boolean = inDirective || t.startsWith('#');
    inDirective = directive && t.endsWith('\\');
    const text = directive
      ? t
      : t
          .replace(/\s+/g, ' ')
          .replace(/\s*([,;(){}[\]?:*/%&|^]|==|!=|<=|>=|<<|>>|[+\-*/%&^|]=|=)\s*/g, '$1');
    lines.push({ text, directive });
  }
  let acc = '';
  let prevDirective = false;
  for (const { text, directive } of lines) {
    if (!acc) {
      acc = text;
    } else {
      const sep = directive || prevDirective ? '\n' : /[,;(){}?=]$/.test(acc) ? '' : ' ';
      acc += sep + text;
    }
    prevDirective = directive;
  }
  return acc;
}

// Generates a self-contained, MIT-licensed, zero-dependency WebGL2 runtime tree-shaken to only the exported shaders.
export function buildPortableRuntime(
  shaders: Shader[],
  options: { flatten?: boolean; forceDepth?: boolean; forceBaseSample?: boolean; forceCustom?: boolean } = {},
): { code: string; summary: ShaderExportSummary } {
  const useFlatten = options.flatten !== false;
  const presetKinds = new Set<ShaderPresetKind>();
  const flatPlans = new Map<string, ExportCompiledPass[]>();
  const singlePresetPasses = new Map<string, { source: string; downsample: ShaderDownsample; feedback: boolean; controls: ShaderControl[] }[]>();

  for (const shader of shaders) {
    const active = shaderLayers(shader).filter(l => l.enabled !== false);
    if (!active.length) continue;
    const flat = flattenShader(shader, useFlatten);
    if (flat.savedPasses > 0) {
      flatPlans.set(shaderPlanKey(active), flat.passes);
    } else {
      for (const layer of active) if (layer.kind !== 'custom') presetKinds.add(layer.kind);
    }
  }

  for (const kind of presetKinds) {
    const meta = SHADER_PRESETS[kind];
    const layer: ShaderLayer = { kind, colors: meta.colors, speed: meta.speed, scale: meta.scale };
    singlePresetPasses.set(kind, passesOf(layer).map(pass => ({
      source: compactGlsl(shakeGlslTopLevel(pass.fragment)),
      downsample: pass.downsample ?? 1,
      feedback: Boolean(pass.feedback),
      controls: meta.controls,
    })));
  }

  // Compact preset table: [kind] -> [{ s: body, d, f, c }] (shares PRE/POST once across all passes).
  const presetsJson = JSON.stringify(
    Object.fromEntries([...singlePresetPasses].map(([kind, list]) => [
      kind,
      list.map(p => ({
        s: p.source,
        ...(p.downsample !== 1 ? { d: p.downsample } : {}),
        ...(p.feedback ? { f: 1 } : {}),
        ...(p.controls.length ? { c: p.controls.map(c => [c.name, c.type[0], c.default, c.type === 'float' ? c.min : 0, c.type === 'float' ? c.max : 1]) } : {}),
      })),
    ])),
  );

  // Compact flattened plans: [planKey] -> [{ s: body, m: merged, d, l, g: [[layerIndex, passIndex, prefix, controls]] }]
  const plansJson = JSON.stringify(
    Object.fromEntries([...flatPlans].map(([key, passes]) => [
      key,
      passes.map(p => ({
        s: p.raw ? p.body : compactGlsl(p.body),
        ...(p.merged ? { m: 1 } : {}),
        ...(p.raw ? { r: 1 } : {}),
        ...(p.downsample !== 1 ? { d: p.downsample } : {}),
        ...(p.feedback ? { f: 1 } : {}),
        ...(p.layerStart ? { l: 1 } : {}),
        g: p.stages.map(st => [
          st.layerIndex,
          st.passIndex,
          st.prefix,
          st.controls.map(c => [c.name, c.type[0], c.default, c.type === 'float' ? c.min : 0, c.type === 'float' ? c.max : 1]),
        ]),
      })),
    ])),
  );

  const hasCustom = Boolean(options.forceCustom) || shaders.some(s => shaderLayers(s).some(l => l.kind === 'custom'));
  const hasDepth = Boolean(options.forceDepth) || shaders.some(s => shaderLayers(s).some(l =>
    l.kind === 'depth-relight'
    || (l.kind === 'custom' && (l.passes ?? []).some(p => /\b(?:sampleDepth|sampleNormal|u_depth_map|u_has_depth_map)\b/.test(p.fragment))),
  ));
  const usesBaseSample = Boolean(options.forceBaseSample)
    || [...singlePresetPasses.values()].some(list => list.some(p => /\bbaseSample\b/.test(p.source)))
    || [...flatPlans.values()].some(list => list.some(p => /\bbaseSample\b/.test(p.body)))
    || shaders.some(s => shaderLayers(s).some(l => l.kind === 'custom' && (l.passes ?? []).some(p => /\bbaseSample\b/.test(p.fragment))));
  let rawPrelude = hasDepth
    ? BASE_PRELUDE
    : BASE_PRELUDE
        .replace(/uniform sampler2D u_depth_map;\nuniform int u_has_depth_map;\nuniform vec4 u_media_rect;\n/, '')
        .replace(/float sampleDepth\(vec2 uv\) \{[\s\S]*?vec3 sampleNormal\(vec2 uv, float strength\) \{[\s\S]*?\n\}\n/, '');
  if (!usesBaseSample) rawPrelude = rawPrelude.replace(/\/\/ The layer below[\s\S]*?vec4 baseSample\(vec2 uv\) \{[\s\S]*?\n\}\n/, '');
  const preludeJson = JSON.stringify(compactGlsl(rawPrelude));
  const postludeJson = JSON.stringify(compactGlsl(POSTLUDE));
  const vertexJson = JSON.stringify(compactGlsl(VERTEX_SOURCE));
  const tokenPattern = SHADER_TOKEN.source;

  const code = `/* Chort Portable WebGL2 Shader Runtime — MIT License (zero dependencies) */
const VS = ${vertexJson};
const PRE = ${preludeJson};
const POST = ${postludeJson};
const PRESETS = ${presetsJson};
const PLANS = ${plansJson};
const TOK = /${tokenPattern}/;
const HEX = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;

const s2l = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const hexSrgb = h => {
  if (!HEX.test(h)) return [0, 0, 0, 1];
  const b = i => parseInt(h.slice(i, i + 2), 16) / 255;
  return [b(1), b(3), b(5), h.length === 9 ? b(7) : 1];
};
let probeCtx;
function resolveCss(raw, el) {
  if (!TOK.test(raw)) return raw;
  const cs = getComputedStyle(el);
  let v = cs.getPropertyValue(raw.slice(4, -1)).trim(), n = 0;
  while (TOK.test(v) && n++ < 6) v = cs.getPropertyValue(v.slice(4, -1)).trim();
  return v || '#000000';
}
function cssSrgb(css) {
  if (HEX.test(css)) return hexSrgb(css);
  if (probeCtx === undefined) {
    const c = document.createElement('canvas'); c.width = c.height = 1;
    probeCtx = c.getContext('2d', { willReadFrequently: true });
  }
  if (!probeCtx) return [0, 0, 0, 1];
  probeCtx.clearRect(0, 0, 1, 1);
  probeCtx.fillStyle = '#010203';
  const sent = probeCtx.fillStyle;
  probeCtx.fillStyle = css;
  if (probeCtx.fillStyle === sent && css !== '#010203') return [0, 0, 0, 1];
  probeCtx.fillRect(0, 0, 1, 1);
  const d = probeCtx.getImageData(0, 0, 1, 1).data;
  return [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
}
function cssLinPremul(css) {
  const [r, g, b, a] = cssSrgb(css);
  return [s2l(r) * a, s2l(g) * a, s2l(b) * a, a];
}
function packColors(colors, el, out) {
  out.fill(0);
  let opaque = true;
  for (let i = 0; i < Math.min(colors.length, 4); i++) {
    const [r, g, b, a] = cssLinPremul(resolveCss(colors[i], el));
    out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = a;
    if (a < 1) opaque = false;
  }
  return opaque;
}
function fitRect(fit, bw, bh, nw, nh) {
  if (!bw || !bh || !nw || !nh || fit === 'fill') return [0, 0, 1, 1];
  const ba = bw / bh, na = nw / nh;
  if (fit === 'none') { const sx = nw / bw, sy = nh / bh; return [(1 - sx) * 0.5, (1 - sy) * 0.5, sx, sy]; }
  if (fit === 'scale-down') return nw <= bw && nh <= bh ? fitRect('none', bw, bh, nw, nh) : fitRect('contain', bw, bh, nw, nh);
  if (fit === 'contain') return na > ba ? [0, (1 - ba / na) * 0.5, 1, ba / na] : [(1 - na / ba) * 0.5, 0, na / ba, 1];
  return na > ba ? [(1 - na / ba) * 0.5, 0, na / ba, 1] : [0, (1 - ba / na) * 0.5, 1, ba / na];
}
function layersOf(shader) {
  if (!shader || typeof shader !== 'object') return [];
  const raw = shader.kind === 'stack' && Array.isArray(shader.layers) ? shader.layers : [shader];
  return raw.filter(l => l && l.enabled !== false);
}
function planKeyOf(layers) {
  const s = layers.map(l => {
    const ds = l.downsample ?? 1;
    if (l.kind === 'custom') {
      const passes = (l.passes || []).map(p => (p.downsample ?? ds) + ':' + (p.feedback ? 1 : 0) + ':' + p.fragment).join('\\x1e');
      const ctrls = (l.controls || []).map(c => c.name + ':' + c.type).join(',');
      return 'custom@' + ctrls + '@' + passes;
    }
    return l.kind + '@' + ds;
  }).join('\\x1d');
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x85ebca6b); }
  return (a >>> 0).toString(36) + '_' + (b >>> 0).toString(36);
}
function wrapFrag(body, raw, merged, ctrls) {
  if (raw) return body;
  if (merged) return PRE + '\\n' + body + '\\n' + POST;
  const decl = (ctrls || []).map(c => 'uniform ' + (c[1] === 'f' ? 'float' : c[1] === 'c' ? 'vec4' : c[1] === 'b' ? 'bool' : 'vec2') + ' ' + (c[0].startsWith('u_') ? c[0] : 'u_' + c[0]) + ';').join('\\n');
  return PRE + (decl ? decl + '\\n' : '') + 'vec4 shade(vec2 uv, vec2 q);\\n' + body + '\\n' + POST;
}

class Runtime {
  constructor() {
    this.entries = new Map();
    this.parentPos = new WeakMap();
    this.gl = null;
    this.ctxCanvas = null;
    this.failed = false;
    this.progs = new Map();
    this.activeProg = null;
    this.dummyTex = null;
    this.scratch = [];
    this.floatFbo = false;
    this.raf = 0;
    this.last = 0;
    this.cScratch = new Float32Array(16);
    this.offscreen = new Set();
    this.reduced = false;
    this.listening = false;
    this.io = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(recs => {
      for (const r of recs) if (r.isIntersecting) this.offscreen.delete(r.target); else this.offscreen.add(r.target);
      this.loop();
    }) : null;
    this.themeObs = typeof MutationObserver !== 'undefined' ? new MutationObserver(() => this.drawAll()) : null;
    this.onVis = () => { if (!document.hidden) this.loop(); };
    this.onLost = e => { e.preventDefault(); this.releaseGl(false); this.gl = null; this.activeProg = null; this.failed = true; this.drawAll(); };
    this.onRestored = () => { this.failed = false; this.gl = null; this.activeProg = null; this.progs.clear(); this.drawAll(); this.loop(); };
    this.onPtr = (e, down, click) => {
      const now = performance.now() / 1000;
      for (const entry of this.entries.values()) {
        if (!entry.opts.interactive || this.offscreen.has(entry.el) || !entry.el.isConnected) continue;
        const r = entry.el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const nx = (e.clientX - r.left) / r.width, ny = (e.clientY - r.top) / r.height;
        if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
          entry.mouse[0] = nx; entry.mouse[1] = ny; entry.mouse[2] = down ? 1 : 0;
          if (click) entry.mouse[3] = now;
          if (!this.animates(entry)) this.draw(entry);
        } else if (entry.mouse[2] > 0 && !down) {
          entry.mouse[2] = 0;
        }
      }
    };
    this.pMove = e => this.onPtr(e, e.buttons > 0, false);
    this.pDown = e => this.onPtr(e, true, true);
    this.pUp = e => this.onPtr(e, false, false);
    this.mql = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    this.reduced = !!(this.mql && this.mql.matches);
    this.onMotion = e => { this.reduced = e.matches; this.drawAll(); this.loop(); };
  }
  listen() {
    if (this.listening || typeof window === 'undefined') return;
    this.listening = true;
    document.addEventListener('visibilitychange', this.onVis);
    for (const [k, fn] of [['pointermove', this.pMove], ['pointerdown', this.pDown], ['pointerup', this.pUp]]) window.addEventListener(k, fn, { passive: true });
    this.mql?.addEventListener?.('change', this.onMotion);
    if (this.themeObs && document.documentElement) {
      this.themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
      if (document.body) this.themeObs.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-theme'] });
    }
  }
  unlisten() {
    if (!this.listening || typeof window === 'undefined') return;
    this.listening = false;
    document.removeEventListener('visibilitychange', this.onVis);
    for (const [k, fn] of [['pointermove', this.pMove], ['pointerdown', this.pDown], ['pointerup', this.pUp]]) window.removeEventListener(k, fn);
    this.mql?.removeEventListener?.('change', this.onMotion);
    this.themeObs?.disconnect();
  }
  context() {
    if (this.gl || this.failed) return this.gl;
    try {
      if (!this.ctxCanvas) {
        this.ctxCanvas = document.createElement('canvas');
        this.ctxCanvas.addEventListener('webglcontextlost', this.onLost);
        this.ctxCanvas.addEventListener('webglcontextrestored', this.onRestored);
      }
      const gl = this.ctxCanvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      if (!gl || gl.isContextLost()) { this.failed = true; return null; }
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      this.floatFbo = !!gl.getExtension('EXT_color_buffer_float');
      this.dummyTex = this.mkTex(gl, 1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      this.gl = gl;
    } catch { this.failed = true; }
    return this.gl;
  }
  mkTex(gl, w, h, inf, fmt, typ, data) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    gl.texImage2D(gl.TEXTURE_2D, 0, inf, w, h, 0, fmt, typ, data);
    return t;
  }
  delFbo(gl, f) { if (f) { gl.deleteFramebuffer(f.fb); gl.deleteTexture(f.tex); } }
  ensureFbo(gl, cur, w, h) {
    if (cur && cur.w === w && cur.h === h) return cur;
    this.delFbo(gl, cur);
    const mk = flt => {
      const tex = this.mkTex(gl, w, h, flt ? gl.RGBA16F : gl.RGBA8, gl.RGBA, flt ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (!ok) { this.delFbo(gl, { fb, tex }); return null; }
      return { fb, tex, w, h };
    };
    let out = this.floatFbo ? mk(true) : null;
    if (!out) { this.floatFbo = false; out = mk(false); }
    return out;
  }
  prog(gl, src, raw) {
    const hit = this.progs.get(src);
    if (hit !== undefined) return hit;
    const mk = (t, c) => {
      const s = gl.createShader(t); gl.shaderSource(s, c); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { gl.deleteShader(s); return null; }
      return s;
    };
    const vs = mk(gl.VERTEX_SHADER, VS), fs = vs ? mk(gl.FRAGMENT_SHADER, src) : null;
    if (!vs || !fs) { if (vs) gl.deleteShader(vs); this.progs.set(src, null); return null; }
    const p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs); gl.bindAttribLocation(p, 0, 'a'); gl.linkProgram(p);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { gl.deleteProgram(p); this.progs.set(src, null); return null; }
    const u = new Map(), n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      if (info) { const k = info.name.replace(/\\[0\\]$/, ''); u.set(k, gl.getUniformLocation(p, k)); }
    }
    const entry = { p, u, raw };
    this.progs.set(src, entry);
    return entry;
  }
  stepsFor(entry) {
    const plan = entry.planKey ? PLANS[entry.planKey] : null;
    if (plan) return plan;
    const out = [];
    entry.layers.forEach((layer, li) => {
      if (layer.kind === 'custom') {
        ${hasCustom ? `const ctrls = (layer.controls || []).map(c => [c.name, c.type[0], c.default, c.type === 'float' ? c.min : 0, c.type === 'float' ? c.max : 1]);
        (layer.passes || []).forEach((pass, pi) => {
          const isRaw = /^\\s*#version\\s+300\\s+es\\b/.test(pass.fragment);
          out.push({ s: isRaw ? pass.fragment.trimStart() : pass.fragment, r: isRaw ? 1 : 0, d: pass.downsample || layer.downsample || 1, f: pass.feedback ? 1 : 0, l: pi === 0 ? 1 : 0, g: [[li, pi, '', ctrls]] });
        });` : ''}
      } else {
        const list = PRESETS[layer.kind];
        if (!list) return;
        list.forEach((pass, pi) => {
          out.push({ s: pass.s, r: 0, d: pass.d || layer.downsample || 1, f: pass.f || 0, l: pi === 0 ? 1 : 0, g: [[li, pi, '', pass.c || []]] });
        });
      }
    });
    return out;
  }
  mount(el, shader, options) {
    this.unmount(el);
    const rawAttr = !shader ? el.getAttribute('data-shader') : null;
    const parsed = shader || (rawAttr ? JSON.parse(rawAttr) : null);
    const layers = layersOf(parsed);
    if (!layers.length) return () => {};
    this.listen();
    const isMedia = el.tagName === 'IMG' || el.tagName === 'VIDEO';
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    const opts = { respectReducedMotion: true, reducedMotionTime: 0, maxDpr: 2, interactive: true, maxSize: 2048, ...options };
    let savedOpacity = '', savedPos = '', savedIso = '';
    if (isMedia) {
      savedOpacity = el.style.opacity;
      el.style.opacity = '0';
      const parent = el.parentElement;
      if (parent) {
        const rec = this.parentPos.get(parent);
        if (rec) rec.n++;
        else if (getComputedStyle(parent).position === 'static') {
          this.parentPos.set(parent, { n: 1, saved: parent.style.position });
          parent.style.position = 'relative';
        }
      }
      canvas.style.cssText = 'position:absolute;pointer-events:none;display:block';
      el.insertAdjacentElement('afterend', canvas);
    } else {
      savedIso = el.style.isolation; savedPos = el.style.position;
      el.style.isolation = 'isolate';
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:-1;border-radius:inherit;pointer-events:none;display:block';
      el.prepend(canvas);
    }
    const syncOverlay = () => {
      if (!isMedia) return;
      const cs = getComputedStyle(el);
      Object.assign(canvas.style, {
        position: cs.position === 'fixed' ? 'fixed' : 'absolute',
        left: el.offsetLeft + 'px', top: el.offsetTop + 'px',
        width: el.offsetWidth + 'px', height: el.offsetHeight + 'px',
        borderRadius: cs.borderRadius, transform: cs.transform,
        transformOrigin: cs.transformOrigin, zIndex: cs.zIndex,
      });
    };
    const pk = planKeyOf(layers);
    ${hasDepth ? "const dSrc = el.getAttribute('data-depth-src') || '';" : ''}
    const entry = {
      el, media: isMedia ? el : null, canvas, ctx: canvas.getContext('2d'),
      shader: parsed, layers, planKey: PLANS[pk] ? pk : null,
      opts, w: 0, h: 0, phase: 0, frame: 0, mediaTex: null, mW: 0, mH: 0, mKey: '',
      ${hasDepth ? 'dImg: null, dTex: null, dKey: \'\',' : ''}
      fb: new Map(), mouse: [0.5, 0.5, 0, -1], scroll: [0.5, 0],
      saved: { isMedia, savedOpacity, savedPos, savedIso, parent: isMedia ? el.parentElement : null },
      syncOverlay, ro: null, onMedia: null,
    };
    ${hasDepth ? `if (dSrc) {
      const di = new Image();
      di.decoding = 'async';
      di.onload = () => { if (this.entries.get(el) === entry) { entry.dKey = ''; this.draw(entry); this.loop(); } };
      di.src = dSrc;
      entry.dImg = di;
    }` : ''}
    entry.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      entry.w = el.clientWidth || el.offsetWidth; entry.h = el.clientHeight || el.offsetHeight;
      syncOverlay();
      this.draw(entry);
    }) : null;
    entry.ro?.observe(el);
    if (isMedia && el.parentElement) entry.ro?.observe(el.parentElement);
    this.io?.observe(el);
    if (isMedia) {
      entry.onMedia = () => { entry.mKey = ''; syncOverlay(); this.draw(entry); this.loop(); };
      el.addEventListener(el.tagName === 'IMG' ? 'load' : 'loadeddata', entry.onMedia);
      if (el.tagName === 'VIDEO') { el.addEventListener('play', entry.onMedia); el.addEventListener('seeked', entry.onMedia); }
    }
    this.entries.set(el, entry);
    entry.w = el.clientWidth || el.offsetWidth; entry.h = el.clientHeight || el.offsetHeight;
    syncOverlay();
    this.draw(entry);
    this.loop();
    return () => this.unmount(el);
  }
  unmount(el) {
    const entry = this.entries.get(el);
    if (!entry) return;
    if (entry.dImg) { entry.dImg.onload = null; entry.dImg = null; }
    entry.ro?.disconnect();
    this.io?.unobserve(el);
    this.offscreen.delete(el);
    if (entry.onMedia) {
      el.removeEventListener(el.tagName === 'IMG' ? 'load' : 'loadeddata', entry.onMedia);
      el.removeEventListener('play', entry.onMedia);
      el.removeEventListener('seeked', entry.onMedia);
    }
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      if (entry.mediaTex) gl.deleteTexture(entry.mediaTex);
      if (entry.dTex) gl.deleteTexture(entry.dTex);
      for (const p of entry.fb.values()) { this.delFbo(gl, p.a); this.delFbo(gl, p.b); }
    }
    entry.canvas.remove();
    if (entry.saved.isMedia) {
      el.style.opacity = entry.saved.savedOpacity;
      const rec = entry.saved.parent && this.parentPos.get(entry.saved.parent);
      if (rec && --rec.n <= 0) {
        this.parentPos.delete(entry.saved.parent);
        if (entry.saved.parent.style.position === 'relative' && !rec.saved) entry.saved.parent.style.position = '';
      }
    } else {
      el.style.isolation = entry.saved.savedIso;
      el.style.position = entry.saved.savedPos;
    }
    this.entries.delete(el);
    if (!this.entries.size) {
      if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
      this.unlisten();
    }
  }
  setParams(el, params, layerIndex = 0) {
    const entry = this.entries.get(el);
    if (!entry || !entry.layers[layerIndex]) return;
    entry.layers[layerIndex].params = { ...(entry.layers[layerIndex].params || {}), ...params };
    this.draw(entry);
  }
  animates(entry) {
    if (this.offscreen.has(entry.el)) return false;
    if (entry.opts.respectReducedMotion && this.reduced) return false;
    if (entry.media && entry.media.tagName === 'VIDEO' && !entry.media.paused && !entry.media.ended) return true;
    return entry.layers.some(l => (l.speed || 0) > 0) || this.stepsFor(entry).some(s => s.f);
  }
  loop() {
    if (this.raf || this.failed || document.hidden || ![...this.entries.values()].some(e => this.animates(e))) return;
    this.last = performance.now();
    const tick = now => {
      this.raf = 0;
      if (this.failed || document.hidden) return;
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      let moving = false;
      for (const e of this.entries.values()) {
        if (this.animates(e)) { e.phase += dt; moving = true; this.draw(e, dt); }
      }
      if (moving) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  drawAll() { for (const e of this.entries.values()) this.draw(e); }
  uploadMedia(gl, entry) {
    const m = entry.media;
    if (!m) return null;
    const isVid = m.tagName === 'VIDEO';
    const nw = isVid ? m.videoWidth : m.naturalWidth, nh = isVid ? m.videoHeight : m.naturalHeight;
    if (!nw || !nh || (isVid ? m.readyState < 2 : !m.complete)) return null;
    const key = isVid ? '' : (m.currentSrc || m.src) + ':' + nw + 'x' + nh;
    if (!entry.mediaTex) entry.mediaTex = this.mkTex(gl, 1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null);
    if (isVid || entry.mKey !== key) {
      gl.bindTexture(gl.TEXTURE_2D, entry.mediaTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, m);
        if (!isVid) { gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); }
      } catch { return null; } finally { gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0); }
      entry.mW = nw; entry.mH = nh; entry.mKey = key;
    }
    return { tex: entry.mediaTex, w: entry.mW, h: entry.mH };
  }
  ${hasDepth ? `uploadDepth(gl, entry) {
    const img = entry.dImg;
    if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) return null;
    const key = (img.currentSrc || img.src) + ':' + img.naturalWidth + 'x' + img.naturalHeight;
    if (!entry.dTex) entry.dTex = this.mkTex(gl, 1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null);
    if (entry.dKey !== key) {
      gl.bindTexture(gl.TEXTURE_2D, entry.dTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
      try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img); }
      catch { return null; } finally { gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0); }
      entry.dKey = key;
    }
    return entry.dTex;
  }` : ''}
  draw(entry, dt = 1 / 60) {
    const { el, canvas } = entry;
    const cssW = entry.w || el.clientWidth || el.offsetWidth;
    const cssH = entry.h || el.clientHeight || el.offsetHeight;
    if (!cssW || !cssH) return;
    const dpr = Math.min(window.devicePixelRatio || 1, entry.opts.maxDpr);
    const k = Math.min(1, entry.opts.maxSize / Math.max(cssW * dpr, cssH * dpr, 1));
    const w = Math.max(1, Math.round(cssW * dpr * k)), h = Math.max(1, Math.round(cssH * dpr * k));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = entry.ctx || (entry.ctx = canvas.getContext('2d'));
    if (!ctx) return;
    const gl = this.context();
    const steps = gl ? this.stepsFor(entry) : [];
    const baseTime = entry.opts.respectReducedMotion && this.reduced ? entry.opts.reducedMotionTime : entry.phase;
    if (el.isConnected) {
      const r = el.getBoundingClientRect(), vh = window.innerHeight || 1;
      const p = Math.min(1, Math.max(0, (vh - r.top) / (vh + r.height)));
      entry.scroll[1] = (p - entry.scroll[0]) / Math.max(dt, 0.004);
      entry.scroll[0] = p;
    }
    const res = gl && steps.length ? this.render(gl, entry, steps, w, h, cssW, baseTime, dt) : null;
    if (!res) {
      if (entry.media) { el.style.opacity = entry.saved.savedOpacity; ctx.clearRect(0, 0, w, h); return; }
      const cols = (entry.layers[0]?.colors || ['#000000', '#000000']).map(c => resolveCss(c, el));
      const g = ctx.createLinearGradient(0, 0, w, h);
      cols.forEach((c, i) => g.addColorStop(i / Math.max(1, cols.length - 1), c));
      ctx.globalCompositeOperation = 'source-over'; ctx.clearRect(0, 0, w, h); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      return;
    }
    if (entry.media) el.style.opacity = '0';
    ctx.globalCompositeOperation = res.opaque ? 'copy' : 'source-over';
    if (!res.opaque) ctx.clearRect(0, 0, w, h);
    ctx.drawImage(gl.canvas, 0, gl.drawingBufferHeight - res.ph, res.pw, res.ph, 0, 0, w, h);
    entry.frame++;
  }
  render(gl, entry, steps, w, h, cssW, baseTime, dt) {
    if (gl.isContextLost()) return null;
    if (gl.canvas.width < w || gl.canvas.height < h) { gl.canvas.width = Math.max(gl.canvas.width, w); gl.canvas.height = Math.max(gl.canvas.height, h); }
    const media = this.uploadMedia(gl, entry);
    ${hasDepth ? 'const depthTex = this.uploadDepth(gl, entry);' : ''}
    const mFit = media ? fitRect(getComputedStyle(entry.el).objectFit || 'fill', w, h, media.w, media.h) : [0, 0, 1, 1];
    let curTex = media ? media.tex : null, curW = media ? media.w : w, curH = media ? media.h : h, curM = !!media, curR = mFit;
    let origTex = curTex, origM = curM, origR = curR, opaque = !entry.media, finalW = w, finalH = h;
    const now = performance.now() / 1000, click = entry.mouse[3] >= 0 ? Math.max(0, now - entry.mouse[3]) : -1;
    for (let s = 0; s < steps.length; s++) {
      const st = steps[s], last = s === steps.length - 1;
      const pr = this.prog(gl, wrapFrag(st.s, !!st.r, !!st.m, st.g[0]?.[3]), !!st.r);
      if (!pr) return null;
      if (st.l) { origTex = curTex; origM = curM; origR = curR; }
      const ds = st.d || 1, pw = Math.max(1, Math.round(w * ds)), ph = Math.max(1, Math.round(h * ds));
      if (last) { finalW = pw; finalH = ph; }
      let target = null, fbPair = null, prevTex = this.dummyTex;
      if (st.f) {
        const key = String(s);
        fbPair = entry.fb.get(key);
        if (!fbPair || fbPair.a.w !== pw || fbPair.a.h !== ph) {
          if (fbPair) { this.delFbo(gl, fbPair.a); this.delFbo(gl, fbPair.b); }
          const fa = this.ensureFbo(gl, null, pw, ph), fb = fa ? this.ensureFbo(gl, null, pw, ph) : null;
          if (!fa || !fb) { this.delFbo(gl, fa); return null; }
          fbPair = { a: fa, b: fb, flip: false };
          for (const t of [fbPair.a, fbPair.b]) { gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.viewport(0, 0, pw, ph); gl.clearColor(0.5, 0.5, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
          entry.fb.set(key, fbPair);
        }
        prevTex = (fbPair.flip ? fbPair.b : fbPair.a).tex;
        if (!last) target = fbPair.flip ? fbPair.a : fbPair.b;
      } else if (!last) {
        const free = t => t.tex !== curTex && t.tex !== origTex;
        let slot = this.scratch.findIndex(t => free(t) && t.w === pw && t.h === ph);
        if (slot < 0) slot = this.scratch.length < 8 ? this.scratch.length : this.scratch.findIndex(free);
        const nf = this.ensureFbo(gl, this.scratch[slot] || null, pw, ph);
        if (!nf) return null;
        this.scratch[slot] = nf;
        target = nf;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
      gl.viewport(0, 0, pw, ph);
      if (this.activeProg !== pr.p) { gl.useProgram(pr.p); this.activeProg = pr.p; }
      const u = pr.u;
      const f1 = (k, v) => { const l = u.get(k); if (l) gl.uniform1f(l, v); };
      const i1 = (k, v) => { const l = u.get(k); if (l) gl.uniform1i(l, v); };
      const f2 = (k, x, y) => { const l = u.get(k); if (l) gl.uniform2f(l, x, y); };
      const f4 = (k, a, b, c, d) => { const l = u.get(k); if (l) gl.uniform4f(l, a, b, c, d); };
      for (const [li, pi, pfx, ctrls] of st.g) {
        const layer = entry.layers[li];
        if (!layer) continue;
        const op = packColors(layer.colors || ['#000000', '#000000'], entry.el, this.cScratch);
        if (last && !entry.media) opaque = op;
        const cl = u.get('u_' + pfx + 'colors');
        if (cl) gl.uniform4fv(cl, this.cScratch);
        i1('u_' + pfx + 'count', (layer.colors || []).length || 2);
        f1('u_' + pfx + 'time', baseTime * (layer.speed ?? 0.5));
        f1('u_' + pfx + 'scale', layer.scale ?? 1);
        i1('u_' + pfx + 'pass', pi);
        const params = layer.params || {};
        for (const [name, typ, def, mn, mx] of ctrls) {
          const uName = pfx ? 'u_' + pfx + (name[0] === '_' ? 'x' + name : name) : (name.startsWith('u_') ? name : 'u_' + name);
          const loc = u.get(uName);
          if (!loc) continue;
          const raw = ({}).hasOwnProperty.call(params, name) ? params[name] : def;
          if (typ === 'f') gl.uniform1f(loc, typeof raw === 'number' && Number.isFinite(raw) ? Math.min(mx, Math.max(mn, raw)) : def);
          else if (typ === 'b') gl.uniform1i(loc, (typeof raw === 'boolean' ? raw : def) ? 1 : 0);
          else if (typ === 'v') { const pair = Array.isArray(raw) && raw.length === 2 ? raw : def; const cl = (v, fb) => { let n = typeof v === 'number' && Number.isFinite(v) ? v : fb; if (mn !== undefined) n = Math.max(mn, n); if (mx !== undefined) n = Math.min(mx, n); return n; }; gl.uniform2f(loc, cl(pair[0], def[0]), cl(pair[1], def[1])); }
          else if (typ === 'c') { const css = resolveCss(typeof raw === 'string' ? raw : def, entry.el); const [r, g, b, a] = pr.raw ? cssSrgb(css) : cssLinPremul(css); gl.uniform4f(loc, r, g, b, a); }
        }
      }
      f1('u_time', baseTime);
      f1('u_delta', dt);
      i1('u_frame', entry.frame);
      f2('u_resolution', pw, ph);
      f1('u_dpr', pw / (cssW || pw));
      f4('u_mouse', entry.mouse[0], entry.mouse[1], entry.mouse[2], click);
      f2('u_scroll', entry.scroll[0], entry.scroll[1]);
      i1('u_output_srgb', last ? 1 : 0);
      i1('u_has_tex', curTex ? 1 : 0);
      i1('u_tex_media', curM ? 1 : 0);
      f2('u_tex_size', curW, curH);
      f4('u_tex_rect', curR[0], curR[1], curR[2], curR[3]);
      i1('u_has_orig', origTex ? 1 : 0);
      i1('u_orig_media', origM ? 1 : 0);
      f4('u_orig_rect', origR[0], origR[1], origR[2], origR[3]);
      ${hasDepth ? 'f4(\'u_media_rect\', mFit[0], mFit[1], mFit[2], mFit[3]);' : ''}
      const bind = (i, k, t) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t || this.dummyTex); i1(k, i); };
      bind(0, 'u_tex', curTex); bind(1, 'u_orig', origTex); bind(2, 'u_prev', prevTex);
      ${hasDepth ? "bind(3, 'u_depth_map', depthTex); i1('u_has_depth_map', depthTex ? 1 : 0);" : ''}
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (last && fbPair) {
        const wr = fbPair.flip ? fbPair.a : fbPair.b;
        gl.bindFramebuffer(gl.FRAMEBUFFER, wr.fb); gl.viewport(0, 0, pw, ph); i1('u_output_srgb', 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        fbPair.flip = !fbPair.flip;
      } else if (fbPair && target) {
        fbPair.flip = !fbPair.flip;
        curTex = target.tex; curW = pw; curH = ph; curM = false; curR = [0, 0, 1, 1];
      } else if (target) {
        curTex = target.tex; curW = pw; curH = ph; curM = false; curR = [0, 0, 1, 1];
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { opaque, pw: finalW, ph: finalH };
  }
  releaseGl(delProgs) {
    const gl = this.gl;
    for (const e of this.entries.values()) { e.mediaTex = null; e.mKey = ''; e.dTex = null; e.dKey = ''; e.fb.clear(); }
    if (gl && !gl.isContextLost()) {
      for (const s of this.scratch) this.delFbo(gl, s);
      if (this.dummyTex) gl.deleteTexture(this.dummyTex);
      if (delProgs) for (const p of this.progs.values()) if (p) gl.deleteProgram(p.p);
    }
    this.scratch = []; this.dummyTex = null;
    if (delProgs) this.progs.clear();
  }
  destroy() {
    for (const el of [...this.entries.keys()]) this.unmount(el);
    this.unlisten();
    this.io?.disconnect();
    this.releaseGl(true);
    if (this.ctxCanvas) {
      this.ctxCanvas.removeEventListener('webglcontextlost', this.onLost);
      this.ctxCanvas.removeEventListener('webglcontextrestored', this.onRestored);
      this.gl?.getExtension?.('WEBGL_lose_context')?.loseContext();
      this.ctxCanvas.width = this.ctxCanvas.height = 0;
      this.ctxCanvas = null;
    }
    this.gl = null; this.activeProg = null;
  }
}

let shared;
const rt = () => (shared || (shared = new Runtime()));

export function mountShader(el, shader, options) {
  return rt().mount(el, shader, options);
}
export function mountShaders(root = document, options) {
  if (!root || typeof root.querySelectorAll !== 'function') return () => {};
  const els = [];
  if (root instanceof HTMLElement && root.hasAttribute('data-shader')) els.push(root);
  for (const node of root.querySelectorAll('[data-shader]')) if (node instanceof HTMLElement) els.push(node);
  const stops = els.map(el => rt().mount(el, undefined, options));
  return () => { for (const stop of stops) stop(); };
}
export function setShaderParams(el, params, layerIndex = 0) {
  rt().setParams(el, params, layerIndex);
}
export function destroyShaders() {
  if (shared) { shared.destroy(); shared = undefined; }
}
`;

  const summary = summarizeExportShaders(shaders, 'chort-shaders.js', useFlatten);
  const compact = code.replace(/^[ \t]+/gm, '').replace(/^\/\/[^\n]*\n/gm, '').replace(/\n{2,}/g, '\n');
  return { code: compact, summary };
}

// Preserves previously promoted presets and flattened plans when a second board is promoted into an existing project.
export function mergePortableRuntime(existingCode: string, nextShaders: Shader[], options: { flatten?: boolean } = {}): { code: string; summary: ShaderExportSummary } {
  const prevPresets = /^const PRESETS = (\{.*\});$/m.exec(existingCode)?.[1];
  const prevPlans = /^const PLANS = (\{.*\});$/m.exec(existingCode)?.[1];
  const built = buildPortableRuntime(nextShaders, {
    ...options,
    forceDepth: /\bu_depth_map\b/.test(existingCode),
    forceBaseSample: /\bbaseSample\b/.test(existingCode),
    forceCustom: /\(layer\.passes \|\| \[\]\)/.test(existingCode),
  });
  if (!prevPresets && !prevPlans) return built;
  try {
    let merged = built.code;
    if (prevPresets) {
      const oldP = JSON.parse(prevPresets) as Record<string, unknown>;
      const newMatch = /^const PRESETS = (\{.*\});$/m.exec(merged);
      if (newMatch) {
        const newP = JSON.parse(newMatch[1]) as Record<string, unknown>;
        const replacement = `const PRESETS = ${JSON.stringify({ ...oldP, ...newP })};`;
        merged = merged.replace(newMatch[0], () => replacement);
      }
    }
    if (prevPlans) {
      const oldL = JSON.parse(prevPlans) as Record<string, unknown>;
      const newMatch = /^const PLANS = (\{.*\});$/m.exec(merged);
      if (newMatch) {
        const newL = JSON.parse(newMatch[1]) as Record<string, unknown>;
        const replacement = `const PLANS = ${JSON.stringify({ ...oldL, ...newL })};`;
        merged = merged.replace(newMatch[0], () => replacement);
      }
    }
    return { code: merged, summary: built.summary };
  } catch {
    return built;
  }
}
