// The app preview's sample document and the agent's scripted turns. AppPreview.tsx renders it; PreviewPanels.tsx draws the side panels.
import { SWAPS, type SwapId } from './mischief.ts';

export type Id = 'board' | 'nav' | 'hero' | 'title' | 'sub' | 'plans' | 'free' | 'also' | 'still' | 'footer';
export type Kind = 'frame' | 'row' | 'col' | 'text' | 'card';
export type Layer = { id: Id; name: string; depth: number; kind: Kind; note?: boolean; swap?: SwapId };
export type Box = { x: number; y: number; w: number; h: number };
export type Edit = { x?: number; y?: number; w?: number; h?: number; fill?: number; radius?: number; text?: string };

export const LAYERS: Layer[] = [
  { id: 'board', name: 'Pricing', depth: 0, kind: 'frame' },
  { id: 'nav', name: 'Nav', depth: 1, kind: 'row' },
  { id: 'hero', name: 'Hero', depth: 1, kind: 'col' },
  { id: 'title', name: 'Pick a plan. Any plan.', depth: 2, kind: 'text' },
  { id: 'sub', name: SWAPS.billed.from, depth: 2, kind: 'text', swap: 'billed' },
  { id: 'plans', name: 'Plans', depth: 1, kind: 'row' },
  { id: 'free', name: 'Free', depth: 2, kind: 'card' },
  { id: 'also', name: 'Also free', depth: 2, kind: 'card', note: true },
  { id: 'still', name: 'Still free', depth: 2, kind: 'card' },
  { id: 'footer', name: 'Footer', depth: 1, kind: 'row' },
];
export const order = (id: Id) => LAYERS.findIndex(layer => layer.id === id);
// A layer's parent: the nearest layer above it one level up.
export const parentOf = (id: Id): Id | null => {
  const i = order(id), depth = LAYERS[i].depth;
  for (let j = i - 1; j >= 0; j -= 1) if (LAYERS[j].depth === depth - 1) return LAYERS[j].id;
  return null;
};
export const hasChildren = (id: Id) => LAYERS[order(id) + 1]?.depth > LAYERS[order(id)].depth;

export const PLANS: { id: Id; name: string; features: string[] }[] = [
  { id: 'free', name: 'Free', features: ['Every feature', 'Every agent', 'Your files'] },
  { id: 'also', name: 'Also free', features: ['Every feature', 'In dark mode', 'Feels pricier'] },
  { id: 'still', name: 'Still free', features: ['Every feature', 'No card', 'No catch'] },
];
// Fills the inspector offers; `dark` flips the ink so the text stays readable.
export const FILLS: { value: string; dark?: boolean }[] = [{ value: '#F6F1E7' }, { value: '#ECE4D2' }, { value: '#F1DCD2' }, { value: '#DCE3D3' }, { value: '#1F1B16', dark: true }];
export const FILLABLE: Id[] = ['board', 'free', 'also', 'still'];
export const FILL_DEFAULT: Partial<Record<Id, number>> = { board: 0, free: 1, also: 1, still: 2 };
export const ROUNDED: Id[] = ['free', 'also', 'still'];
export const TEXTS: Partial<Record<Id, string>> = { title: 'Pick a plan. Any plan.', sub: SWAPS.billed.from };
// The board is a 1280 px page drawn 520 px wide at 41 %; the inspector and the size pill speak in page pixels.
export const BOARD = 520, U = 1280 / BOARD;
export const ZOOMS = [20, 30, 41, 50, 67, 80, 100]; // percent of the page's own size

export const COMMENT = { author: 'Dee', time: '2m', text: 'make the middle plan dark. it should feel like the pricier one' };

// The agent's turns: each step waits its gap in ms, then applies its patch. Dee's comment lands between the two turns.
export type Run = { landed: number; at: Id | null; pin: 'none' | 'open' | 'resolved'; dark: boolean; done: number; live: boolean; started: number };
export const TURNS: { title: string; steps: [number, Partial<Run>][] }[] = [
  { title: 'Pricing board', steps: [[0, { landed: 1, at: 'board' }], [320, { landed: 2, at: 'nav' }], [320, { landed: 3, at: 'hero' }], [240, { landed: 4, at: 'title' }],
    [240, { landed: 5, at: 'sub' }], [320, { landed: 9, at: 'plans' }], [600, { landed: 10, at: 'footer' }], [500, { at: null }]] },
  { title: 'Middle plan, now dark', steps: [[0, { at: 'also' }], [700, { dark: true }], [700, { pin: 'resolved', at: null }]] },
];
export const calls = (turn: number) => TURNS[turn].steps.filter(([, patch]) => patch.at).length;

export const SNAPSHOT: Run = { landed: LAYERS.length, at: null, pin: 'open', dark: false, done: 1, live: false, started: 0 }; // the prerender: before turn 2
export const EMPTY: Run = { landed: 0, at: null, pin: 'none', dark: false, done: 0, live: false, started: 0 };
export const END: Run = { landed: LAYERS.length, at: null, pin: 'resolved', dark: true, done: TURNS.length, live: false, started: 0 };

// What the board shows once `undone` of the agent's finished turns are undone (newest first).
export function shown(run: Run, undone: number): Pick<Run, 'landed' | 'dark' | 'pin'> {
  const lost = (turn: number) => run.done > turn && run.done - undone <= turn; // that turn finished, then was undone
  return { landed: lost(0) ? 0 : run.landed, dark: run.dark && !lost(1), pin: lost(0) ? 'none' : lost(1) && run.pin === 'resolved' ? 'open' : run.pin };
}
