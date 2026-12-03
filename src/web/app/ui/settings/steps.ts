export type Step = 'done' | 'current' | 'todo';

// Connect steps: installed, added, first call. Each ticks only on evidence; a later step's evidence proves the earlier ones
// (a successful add found the CLI, a first call means the agent is installed and has chort added). The first open step is current.
export function connectSteps(found: boolean, added: boolean, seen: boolean): [Step, Step, Step] {
  const done = [found || added || seen, added || seen, seen];
  const current = done.indexOf(false);
  return done.map((value, index) => value ? 'done' : index === current ? 'current' : 'todo') as [Step, Step, Step];
}
