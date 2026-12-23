import { WorkspaceClient } from './client/state.ts';

const client = new WorkspaceClient(document.getElementById('world')!);
const status = document.getElementById('status')!;
const error = document.getElementById('error')!;
const files = document.getElementById('files')!;
const turnLine = document.getElementById('turn')!;
const stop = document.getElementById('stop') as HTMLButtonElement;
const initial = new URLSearchParams(location.search).get('file');

function draw(): void {
  status.textContent = `${client.connected ? 'Connected' : 'Disconnected'} · ${client.current ?? 'No file open'}${client.current && client.documents.get(client.current) ? ` · revision ${client.documents.get(client.current)!.rev}` : ''}`;
  error.textContent = client.error;
  files.replaceChildren(...client.files.map(info => {
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.href = `?file=${encodeURIComponent(info.file)}`;
    link.textContent = `${info.name} (${info.artboards} artboards)`;
    row.append(link);
    return row;
  }));
  const turn = client.current ? client.documents.get(client.current)?.turn : null;
  if (turn?.state === 'running') {
    const seconds = Math.floor((Date.now() - Date.parse(turn.startedAt)) / 1000);
    turnLine.textContent = `${turn.actor.name}: ${turn.status} · ${seconds}s · artboards ${turn.artboards.join(', ') || 'none'} · targets ${turn.targets.join(', ') || 'none'}`;
    stop.hidden = false;
    stop.onclick = () => client.stop(client.current!, turn.actor.id, turn.id);
  } else { turnLine.textContent = turn ? `${turn.actor.name}: idle` : 'No active turn'; stop.hidden = true; }
}

client.onChange(draw);
void client.start().then(() => { if (initial) client.open(initial); draw(); });
window.setInterval(() => { if (client.current && client.documents.get(client.current)?.turn?.state === 'running') draw(); }, 1000);
window.addEventListener('beforeunload', () => client.destroy());
