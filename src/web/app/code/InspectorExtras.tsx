import { useState } from 'react';
import { SearchCheck } from 'lucide-react';
import type { Thread } from '../../../shared/code.ts';
import { Section } from '../editor/right/styles/Section.tsx';
import { Button, SearchField, Segmented } from '../ui/controls.tsx';
import { ThreadCard } from './Panels.tsx';
import type { ProjectState } from './useProject.ts';

export function CommentsTab({ state, locate }: { state: ProjectState; locate: (thread: Thread) => void }) {
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  const [query, setQuery] = useState('');
  const list = state.threads.filter(
    (t) => t.status === filter && [t.source, ...t.messages.map((m) => m.text)].join(' ').toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <Section title="Comments">
      <SearchField aria-label="Search comments" placeholder="Search comments" value={query} onChange={setQuery} />
      <Segmented
        row
        fill
        label="Thread status"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'open', label: 'Open' },
          { value: 'resolved', label: 'Resolved' },
        ]}
      />
      {list.map((t) => (
        <ThreadCard key={t.id} state={state} thread={t} locate={() => locate(t)} />
      ))}
      {!list.length && <p className="code-muted">No {filter} comments</p>}
    </Section>
  );
}

export function CheckTab({ state }: { state: ProjectState }) {
  return (
    <Section title="Checks">
      <Button icon={SearchCheck} disabled={!state.project?.trusted || state.checking} onClick={() => void state.check()}>
        {state.checking ? 'Checking…' : 'Run check'}
      </Button>
      {state.report && (
        <div className="code-report">
          <h3>{state.report.ok ? 'Checks passed' : 'Findings'}</h3>
          {state.report.diagnostics && <pre>{state.report.diagnostics}</pre>}
          {state.report.lint.map((l, i) => (
            <p key={i}>
              {l.rule}
              <small className="mono">
                {l.file}:{l.line}
              </small>
            </p>
          ))}
          {state.report.boards.map((b) => (
            <div key={b.boardId}>
              <h3>{b.boardId}</h3>
              {b.errors.map((e, i) => (
                <pre key={i}>{e}</pre>
              ))}
              {b.findings.map((f, i) => (
                <p key={i}>
                  {f.rule}
                  <small>{f.detail}</small>
                </p>
              ))}
              {!b.errors.length && !b.findings.length && <p className="code-muted">Clear</p>}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}
