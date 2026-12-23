import type { Doc } from '../../../../../shared/types.ts';
import { run } from '../../state.ts';
import { ColorField } from './ColorField.tsx';
import { Section } from './Section.tsx';

export function Page({ doc, page }: { doc: Doc; page: string }) {
  const background = doc.pages[page]?.background || '#0A0A0A';
  const token = /^var\((--[\w-]+)\)$/.exec(background)?.[1];
  const set = (value: string) => void run({ name: 'updatePage', args: { id: page, background: value } });
  return <Section title="Page">
    <ColorField label="Page background" className="is-wide" value={token ? doc.tokens[token] ?? '' : background} token={token} tokens={doc.tokens}
      onCommit={set} onBind={name => set(`var(${name})`)} onDetach={() => token && doc.tokens[token] && set(doc.tokens[token])} />
  </Section>;
}
