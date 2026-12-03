import { useState } from 'react';
import { filterShortcuts, SHORTCUTS } from '../../editor/logic.ts';
import { ShortcutList } from '../../editor/Shortcuts.tsx';
import { SearchField } from '../controls.tsx';

export function Shortcuts({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const groups = filterShortcuts(SHORTCUTS, query);
  // The search field keeps Escape to clear itself; an empty one passes it on to close Settings.
  return <div className="set-shortcuts" onKeyDownCapture={event => { if (event.key === 'Escape' && !query) { event.preventDefault(); onClose(); } }}>
    <SearchField className="set-search" placeholder="Search shortcuts" aria-label="Search shortcuts" value={query} onChange={setQuery} />
    {groups.length ? <div className="set-shortcut-columns"><ShortcutList groups={groups} /></div> : <p className="set-empty">No shortcuts match</p>}
  </div>;
}
