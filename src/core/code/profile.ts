import { z } from 'zod';

export const codeInstructions = 'Edit project TSX and CSS on disk. list_boards discovers projects. Pass file and boardId to capture or check. Read anchored comments and resolve after verification.';
const file = z.string(), boardId = z.string();
const capture = { file, boardId, width: z.number().optional(), height: z.number().optional(), state: z.string().optional(),
  steps: z.array(z.record(z.string(), z.union([z.string(),z.number()]))).optional() };
export const codeTools = [
  { name: 'list_boards', action: 'boards', schema: z.object({ file: file.optional() }) },
  { name: 'get_selection', action: 'selection', schema: z.object({ file }) },
  { name: 'get_screenshot', action: 'capture', schema: z.object(capture) },
  { name: 'check_board', action: 'check', schema: z.object({ ...capture, boardId: boardId.optional() }) },
  { name: 'list_comments', action: 'comments', schema: z.object({ file, boardId: boardId.optional() }) },
  { name: 'resolve_comment', action: 'resolve', schema: z.object({ file, id: z.string() }) },
];
