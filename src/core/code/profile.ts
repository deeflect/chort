import { z } from 'zod';

export const codeInstructions = 'Edit project TSX/CSS on disk. list_boards returns boards and system elements/components with usage. Pass file and a board or system id to get_screenshot or check_board. Resolve comments after verifying.';
const file = z.string(), boardId = z.string();
const capture = { file, boardId, width: z.number().optional(), height: z.number().optional(), state: z.string().optional(),
  fullPage: z.boolean().optional(),
  steps: z.array(z.record(z.string(), z.union([z.string(),z.number()]))).optional() };
export const codeTools = [
  { name: 'list_boards', action: 'boards', schema: z.object({ file: file.optional() }) },
  { name: 'get_selection', action: 'selection', schema: z.object({ file }) },
  { name: 'get_screenshot', action: 'capture', schema: z.object(capture) },
  { name: 'check_board', action: 'check', schema: z.object({ ...capture, boardId: boardId.optional() }) },
  { name: 'list_comments', action: 'comments', schema: z.object({ file, boardId: boardId.optional() }) },
  { name: 'resolve_comment', action: 'resolve', schema: z.object({ file, id: z.string() }) },
];
