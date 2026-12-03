// The words the agent swaps while you read, and Dee's comment pins. Edit freely.
// A swap: `from` is the page's own text (what screen readers and the prerender keep), `to` is the agent's version.
// `resolves` names a pin that turns resolved the first time that swap lands.
export const SWAPS = {
  nobody: { from: 'Nobody pays', to: 'Nobody pays. Still' },
  early: { from: 'Early build', to: 'Rough edges' },
  billed: { from: 'Billed never.', to: 'Billed nope.' },
  plan: { from: '$0', to: '$0.00' },
  token: { from: 'One token, every use follows', to: 'One token, every use obeys' },
  resolve: { from: 'You comment. Agents resolve', to: 'You comment. I resolve', resolves: 'resolve' as const },
  undo: { from: "Undo an agent's whole turn", to: 'Undo my whole turn' },
  folder: { from: 'A folder on my disk', to: 'A folder on your disk' },
  close: { from: 'Give your agent\na canvas', to: 'Stop paying for\nmoving rectangles' },
} satisfies Record<string, { from: string; to: string; resolves?: string }>;

export type SwapId = keyof typeof SWAPS;

// Dee's notes to the agent about this page. `resolved` starts resolved; agents never reply.
export const PINS = {
  hero: { time: '2h', text: 'tighter. nobody reads the third line' },
  numbers: { time: '1d', text: 'drop the tool count. say what it costs in context', resolved: true },
  resolve: { time: '3h', text: "say it from your side. you're the one resolving" },
  pains: { time: '5h', text: 'keep the strikethroughs. the old way should look dead' },
} satisfies Record<string, { time: string; text: string; resolved?: boolean }>;

export type PinId = keyof typeof PINS;
