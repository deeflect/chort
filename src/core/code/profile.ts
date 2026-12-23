import { z } from 'zod';
import { stepsSchema } from '../../shared/code.ts';
import { argumentError } from '../tools/contract.ts';

export const codeInstructions = 'Start with list_boards, then edit the source files on disk. After each edit look at get_screenshot, run check_board, fix open list_comments threads and resolve_comment each one. Only the user can grant trust, in the Chort window; ask them when a call needs it.';
const file = z.string(), boardId = z.string();
const cursor = z.string().optional();
const capture = { file, boardId, width: z.number().optional(), height: z.number().optional(), state: z.string().optional(),
  steps: z.array(z.object({}).catchall(z.union([z.string(),z.number()]))).optional() };
export const codeTools = [
  { name: 'list_boards', action: 'boards', readOnly: true, description: 'List projects, or one project\'s boards, system items and CLI path.', example: { file: 'App.chort-code' }, schema: z.object({ file: file.optional(), cursor }).strict() },
  { name: 'get_selection', action: 'selection', readOnly: true, description: 'Read the user\'s picked element, or a comment\'s, with its source, props and edit scope.', example: { file: 'App.chort-code' }, schema: z.object({ file, threadId: z.string().optional(), cursor }).strict() },
  { name: 'get_screenshot', action: 'capture', readOnly: true, description: 'Capture a board or system item; matrix shows every state and size, steps: [{hover|click|focus:css},{key},{at:ms}].', example: { file: 'App.chort-code', boardId: 'home' },
    schema: z.object({ ...capture, threadId: z.string().optional(), fullPage: z.boolean().optional(), matrix: z.boolean().optional(), format: z.enum(['webp','png']).optional(), maxLongEdge: z.number().int().min(64).max(2400).optional() }).strict() },
  { name: 'check_board', action: 'check', readOnly: true, description: 'Check types, lint and renders; final covers every size and state.', example: { file: 'App.chort-code', final: true },
    schema: z.object({ ...capture, boardId: boardId.optional(), final: z.boolean().optional(), cursor }).strict() },
  { name: 'list_comments', action: 'comments', readOnly: true, description: 'List comment threads with their source lines.', example: { file: 'App.chort-code' }, schema: z.object({ file, boardId: boardId.optional(), cursor }).strict() },
  { name: 'resolve_comment', action: 'resolve', readOnly: false, description: 'Resolve a thread; note says what changed.', example: { file: 'App.chort-code', id: 'thread-id', note: 'Fixed spacing' }, schema: z.object({ file, id: z.string(), note: z.string().max(2000).optional() }).strict() },
];

// The published step shape is loose to keep the schema small, so the five real shapes are checked here. press is a common name for key.
export function parseSteps<T extends Record<string, unknown>>(args: T): T {
  if (!Array.isArray(args.steps)) return args;
  const steps = args.steps.map(step => {
    if (!step || typeof step !== 'object' || !Object.hasOwn(step, 'press') || Object.hasOwn(step, 'key')) return step;
    const { press, ...rest } = step as Record<string, unknown>;
    return { ...rest, key: press };
  });
  const bad = steps.findIndex(step => !stepsSchema.safeParse([step]).success);
  if (bad >= 0) throw Error(`steps[${bad}] is not a step: ${JSON.stringify(steps[bad])?.slice(0, 120)}. Use {hover|click|focus: css}, {key: "Enter"} or {at: ms}, one action per step.`);
  return { ...args, steps };
}

// file is this profile's name for what every other surface calls fileId, so both work.
export function parseCodeInput(tool: (typeof codeTools)[number], raw: unknown): Record<string, unknown> {
  const { fileId, ...rest } = (raw ?? {}) as Record<string, unknown>;
  const input = fileId === undefined ? rest : 'file' in rest ? { ...rest, fileId } : { ...rest, file: fileId };
  const parsed = tool.schema.safeParse(input);
  if (!parsed.success) throw Error(argumentError(tool.name, tool.schema, parsed.error, input, tool.example));
  return parseSteps(parsed.data);
}
