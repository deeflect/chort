import { z } from 'zod';

export const codeInstructions = 'Edit TSX/CSS on disk, verify with get_screenshot/check_board, resolve comments.';
const file = z.string(), boardId = z.string();
const steps = 'steps: [{hover|click|focus: css}, {key}, {at: ms}]';
const capture = { file, boardId, width: z.number().optional(), height: z.number().optional(), state: z.string().optional(),
  steps: z.array(z.object({}).catchall(z.union([z.string(),z.number()]))).optional() };
export const codeTools = [
  { name: 'list_boards', action: 'boards', readOnly: true, description: 'Projects, or a project\'s boards and system ids.', schema: z.object({ file: file.optional() }).strict() },
  { name: 'get_selection', action: 'selection', readOnly: true, description: 'Human-picked element or null.', schema: z.object({ file }).strict() },
  { name: 'get_screenshot', action: 'capture', readOnly: true, description: `Capture a board or system id; ${steps}.`,
    schema: z.object({ ...capture, fullPage: z.boolean().optional(), matrix: z.boolean().optional(), format: z.enum(['webp','png']).optional(), maxLongEdge: z.number().int().min(64).max(2400).optional() }).strict() },
  { name: 'check_board', action: 'check', readOnly: true, description: 'Typecheck, lint and render-check one id or all.',
    schema: z.object({ ...capture, boardId: boardId.optional() }).strict() },
  { name: 'list_comments', action: 'comments', readOnly: true, description: 'Comment threads.', schema: z.object({ file, boardId: boardId.optional() }).strict() },
  { name: 'resolve_comment', action: 'resolve', readOnly: false, description: 'Resolve a thread; note = what changed.', schema: z.object({ file, id: z.string(), note: z.string().max(2000).optional() }).strict() },
];
