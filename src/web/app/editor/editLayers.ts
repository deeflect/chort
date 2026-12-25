import type { Operation } from '../../../shared/ops.ts';
import type { Doc } from '../../../shared/types.ts';
import { client, getUi } from '../store.ts';
import { isLocked } from './logic.ts';
import { flash, run } from './state.ts';

// The operation without its locked layers; null when it only names locked ones. A page id or a token edit names no layer and passes.
export function unlocked(doc: Doc, operation: Operation): Operation | null {
  if (operation.name === 'batch') {
    const kept = operation.args.operations.map(step => unlocked(doc, step));
    // Steps that belong together (a new token and the layer that takes it) go together.
    const layers = kept.filter((_, i) => namesLayers(operation.args.operations[i]));
    if (layers.length && layers.every(step => !step)) return null;
    return { name: 'batch', args: { operations: kept.filter(step => step !== null) } };
  }
  const args = operation.args as { id?: string; ids?: string[]; target?: string; updates?: { id: string }[] };
  const one = args.id ?? args.target;
  if (one !== undefined) return isLocked(doc, one) ? null : operation;
  const ids = args.ids?.filter(id => !isLocked(doc, id)), updates = args.updates?.filter(({ id }) => !isLocked(doc, id));
  if ((ids || updates) && !ids?.length && !updates?.length) return null;
  return { ...operation, args: { ...args, ...(ids && { ids }), ...(updates && { updates }) } } as Operation;
}
const namesLayers = ({ args }: Operation) => 'id' in args || 'ids' in args || 'target' in args || 'updates' in args;

// Every layer edit from the inspector goes through here, so a locked layer keeps its values.
export async function editLayers(operation: Operation, file = getUi().active): Promise<string[] | null> {
  const doc = file ? client.documents.get(file)?.doc : undefined;
  const allowed = doc ? unlocked(doc, operation) : operation;
  if (allowed) return run(allowed, file);
  flash('Unlock the layer to change it');
  return null;
}
