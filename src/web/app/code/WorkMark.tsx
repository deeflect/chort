import { WorkingOutline } from '../ui/controls.tsx';
import type { CodeWork } from './presence.ts';

// The outline on a board or System card an agent's call names.
export const WorkMark = ({ work, id, radius }: { work: CodeWork; id: string; radius?: number }) =>
  work.marks.shown.includes(id) ? <WorkingOutline status={work.on[id]} done={work.marks.leaving.includes(id)} radius={radius} /> : null;
