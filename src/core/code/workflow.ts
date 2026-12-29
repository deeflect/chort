import { z } from 'zod';
import type { CodeMethods, PromotePlan, PromoteResult } from '../../shared/code.ts';
import { argumentError, strictDeep } from '../tools/contract.ts';
import { codeTools, parseSteps } from './profile.ts';
import type { createCode } from './service.ts';

const str = z.string().trim().min(1);
const framework = z.enum(['astro','react']);
export const projectTool = {
  name: 'code_project',
  description: 'Preview Draft nodeId, create with expect=preview id. Edit on disk. Review with project fileId, steps e.g. [{click:"summary"}]; screenshot matrix shows every state and size. resolve.note posts a reply. Finish is only for standalone boards promoted from a Draft (for regular or linked boards, use check with final: true).',
  schema: z.strictObject({
    action: z.enum(['preview','create','boards','selection','screenshot','check','comments','resolve','finish']),
    fileId: str.optional(), name: str.optional(), nodeId: str.optional(), framework: framework.optional(),
    expect: str.optional(), boardId: str.optional(), threadId: str.optional(), id: str.optional(), note: str.optional(),
    width: z.number().optional(), height: z.number().optional(), fullPage: z.boolean().optional(), matrix: z.boolean().optional(), state: str.optional(),
    steps: z.array(z.record(z.string(), z.unknown())).optional(), final: z.boolean().optional(), cursor: str.optional(),
  }),
};
type Input = z.infer<typeof projectTool.schema>;
const next = (args: object) => ({ tool: projectTool.name, args });
const topSchema = strictDeep(projectTool.schema);
const PROJECT_EXAMPLES: Record<Input['action'], Record<string, unknown>> = {
  preview: { action: 'preview', fileId: 'App.chort', nodeId: 'n2' },
  create: { action: 'create', fileId: 'App.chort', nodeId: 'n2', expect: '0'.repeat(64) },
  boards: { action: 'boards', fileId: 'App.chort-code' },
  selection: { action: 'selection', fileId: 'App.chort-code', boardId: 'home' },
  screenshot: { action: 'screenshot', fileId: 'App.chort-code', boardId: 'home' },
  check: { action: 'check', fileId: 'App.chort-code', final: true },
  comments: { action: 'comments', fileId: 'App.chort-code' },
  resolve: { action: 'resolve', fileId: 'App.chort-code', id: 'thread-id', note: 'Fixed spacing' },
  finish: { action: 'finish', fileId: 'App.chort-code', boardId: 'home' },
};

function parseOrExplain<T extends z.ZodType>(schema: T, input: unknown, example: Record<string, unknown>): z.infer<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw Error(argumentError(projectTool.name, schema, parsed.error, input, example));
  return parsed.data;
}

export function parseProjectInput(raw: unknown): Input {
  const rawInput = raw ?? {};
  const action = rawInput && typeof rawInput === 'object' && typeof (rawInput as Record<string, unknown>).action === 'string'
    ? (rawInput as { action: string }).action : undefined;
  const example = action && Object.hasOwn(PROJECT_EXAMPLES, action)
    ? PROJECT_EXAMPLES[action as Input['action']]
    : PROJECT_EXAMPLES.boards;
  return parseSteps(parseOrExplain(topSchema, rawInput, example));
}

// Passing technical checks does not imply a clean visual review. Keep the actionable rule names up front.
function reviewed(value: unknown, fileId: string | undefined, finished: boolean) {
  const check = value as CodeMethods['code/check']['result'];
  const targets = [...check.boards, ...check.components ?? [], ...check.elements ?? []];
  const review = new Set<string>();
  for (const target of targets) for (const {rule, heuristic} of target.findings) {
    if (rule === 'port-drift' && (!target.portDrift?.worstRegion || target.portDrift.accepted)) continue;
    if (heuristic) review.add(rule);
  }
  const pending = check.boards.filter(b => check.seeded?.includes(b.boardId));
  return {
    ...(review.size && { review: [...review] }), ...check,
    ...(!finished && !check.linked && pending.length === 1 && { next: next({action:'finish',fileId,boardId:pending[0].boardId}) }),
  };
}

export async function projectAction(code: ReturnType<typeof createCode>, {action,fileId,...args}: Input) {
  if (action === 'preview' || action === 'create') {
    const schema = z.strictObject({
      action: z.literal(action),
      fileId: str,
      nodeId: str,
      name: str.optional(),
      framework: framework.default('astro'),
      ...(action === 'create' ? { expect: z.string().regex(/^[a-f0-9]{64}$/) } : {}),
    });
    const { fileId: sourceFile, nodeId, name, framework: kind, expect } = parseOrExplain(schema, { action, fileId, ...args }, PROJECT_EXAMPLES[action]);
    const request = { sourceFile, nodeIds: [nodeId], framework: kind, name, expect, fromMcp: true };
    if (action === 'preview') {
      const plan = await code.call('promote-preview', request) as PromotePlan;
      if (plan.existing?.length && !name) return {
        existing: plan.existing, next: next({action:'boards',fileId:plan.existing[0].file}),
        hint:'Already implemented. Preview with a new name only if you need another copy.',
      };
      return { ...plan, next: next({action:'create',fileId:sourceFile,nodeId,name,framework:kind,expect:plan.id}) };
    }
    const project = await code.call('promote', request) as PromoteResult;
    const [{id:boardId,module}] = project.items;
    return { ...project, fileId:project.file, boardId, module, framework:kind,
      execution: 'Open the project in Chort to approve preview and checks.',
      next: next({action:'boards',fileId:project.file,boardId}) };
  }
  if ((action === 'finish' || action === 'screenshot') && !args.boardId && fileId) {
    const layout = await code.call('boards',{file:fileId,compact:true}) as CodeMethods['code/boards']['result'];
    if (Array.isArray(layout) || layout.boards.length !== 1) {
      const ids = Array.isArray(layout) ? [] : layout.boards.map(b => b.id);
      const list = ids.length ? ` Available boards: ${ids.join(', ')}. Example: ${JSON.stringify(next({ action, fileId, boardId: ids[0] }))}` : '';
      throw Error(`Pass boardId from code_project boards for this project.${list}`);
    }
    args.boardId = layout.boards[0].id;
  }
  if (action === 'finish') {
    const { fileId: targetFile, boardId } = parseOrExplain(z.strictObject({ action: z.literal('finish'), fileId: str, boardId: str }), { action, fileId, ...args }, PROJECT_EXAMPLES.finish);
    return reviewed(await code.call('finish',{file:targetFile,boardId}), targetFile, true);
  }
  const tool = codeTools.find(t => t.action === (action === 'screenshot' ? 'capture' : action))!;
  if (action === 'selection' || action === 'resolve') {
    if (args.id && args.threadId && args.id !== args.threadId) throw Error('Conflicting id and threadId');
    const id = args.threadId ?? args.id;
    delete args.id;
    delete args.threadId;
    if (id) args[action === 'selection' ? 'threadId' : 'id'] = id;
  }
  const scoped = action === 'selection' || action === 'resolve' || action === 'boards';
  const { file: fileField, ...rawRest } = tool.schema.shape;
  const restShape = Object.fromEntries(Object.entries(rawRest).filter(([key]) => Object.hasOwn(projectTool.schema.shape, key)));
  const actionSchema = z.strictObject({
    action: z.literal(action),
    fileId: fileField,
    ...restShape,
    ...(scoped ? { boardId: str.optional() } : {}),
  });
  const { action: _action, fileId: targetFile, ...parsed } = parseOrExplain(actionSchema, { action, fileId, ...args }, PROJECT_EXAMPLES[action]);
  if (args.boardId && !fileId) throw Error('Pass the project fileId with boardId.');
  const result = await code.call(tool.action, { ...parsed, ...(targetFile !== undefined && { file: targetFile }), inline:true, compact:true,
    ...(action === 'screenshot' && {format:'webp',maxLongEdge:1200}) });
  if (action === 'boards' && args.boardId) {
    const layout = result as CodeMethods['code/boards']['result'];
    const boards = Array.isArray(layout) ? [] : layout.boards.filter(b => b.id === args.boardId);
    if (!boards.length) throw Error('Unknown board: ' + args.boardId);
    return { ...layout, boards };
  }
  if (action === 'selection' && !result) {
    const scope = {fileId,boardId:args.boardId};
    const threads = await code.call('comments',{file:fileId,boardId:args.boardId}) as CodeMethods['code/comments']['result'];
    const open = threads.filter(t => t.status === 'open');
    return { selection:null, open:open.length, next:next(open.length === 1
      ? {action:'selection',fileId,boardId:open[0].boardId,threadId:open[0].id}
      : {action:open.length ? 'comments' : 'boards',...scope}) };
  }
  return action === 'check' ? reviewed(result, fileId, false) : result;
}
