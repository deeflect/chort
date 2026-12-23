import { setUi, useUi } from '../store.ts';
import { Segmented } from './controls.tsx';

// Review / Edit at the right end of the Draft and Code tool docks; the choice persists as the ui store's manualEditing.
// The values stay 'agent' and 'edit' (data-value) so existing selectors and the stored preference keep working.
export function WorkspaceMode() {
  const { manualEditing } = useUi();
  return <Segmented pill label="Workspace mode" className="workspace-mode" value={manualEditing ? 'edit' : 'agent'}
    onChange={mode => setUi({ manualEditing: mode === 'edit' })}
    options={[{ value: 'agent', label: 'Review', tip: 'Review: comment and inspect' }, { value: 'edit', label: 'Edit', tip: 'Edit: edit layers yourself' }]} />;
}
