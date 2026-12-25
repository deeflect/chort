import { useState } from 'react';
import { Search, X } from 'lucide-react';
import { Field, IconButton, Keycap } from '../ui/controls.tsx';
import { Dialog } from '../ui/Dialog.tsx';
import { filterShortcuts, SHORTCUTS, type ShortcutGroup } from './logic.ts';
import './Shortcuts.css';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const keyLabel = (keys: string) => MAC ? keys : keys.replace('⌘', 'Ctrl ');

// Keyboard shortcuts (? , the zoom menu or Settings): every bound key, filtered by label.
export function Shortcuts({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const groups = filterShortcuts(SHORTCUTS, query);
  const filtered = !!query.trim();
  return <Dialog label="Keyboard shortcuts" size="md" className={`shortcuts${filtered ? ' is-filtered' : ''}`} onClose={onClose}>
    <div className="shortcuts-head">
      {!filtered && <h2 className="shortcuts-title">Keyboard shortcuts</h2>}
      <Field icon={Search} className="shortcuts-search" type="search" placeholder="Search shortcuts" aria-label="Search shortcuts" autoFocus value={query} onChange={event => setQuery(event.target.value)} />
      <IconButton icon={X} label="Close" onClick={onClose} />
    </div>
    <div className="shortcuts-body">
      <ShortcutList groups={groups} />
    </div>
  </Dialog>;
}

// The grouped key list, shared by this dialog and Settings > Shortcuts; the caller lays out the columns.
export function ShortcutList({ groups }: { groups: ShortcutGroup[] }) {
  return <>{groups.map(group => <section key={group.group} className="shortcuts-group" aria-label={group.group}>
    <h3 className="shortcuts-group-title">{group.group}</h3>
    {group.items.map(item => <div key={item.label} className="shortcuts-row">
      <span>{item.label}</span>
      <span className="shortcuts-keys">{item.keys.map(keys => <Keycap key={keys}>{keyLabel(keys)}</Keycap>)}</span>
    </div>)}
  </section>)}</>;
}
