// Real chort facts for the landing. The demo screens (Kestrel, Relay, the release list) are fictional products.
export const release = { version: '0.2.5', coreTools: 44 };

export const agents = [
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' },
  { id: 'antigravity', name: 'Antigravity' },
  { id: 'grok', name: 'Grok Build' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'gemini-cli', name: 'Gemini CLI' },
] as const;

export const proof = [
  { value: '$0', label: 'AGPL-3.0, open source' },
  { value: '~6k', label: 'Tokens for the 44 tools in the core profile' },
  { value: '75,953', label: 'Real agent tool calls analyzed' },
] as const;

export const annoyances = [
  { old: 'Mockups that are pictures of a page', now: 'Artboards that are the page, in Chromium' },
  { old: 'Handing designs to agents as screenshots', now: 'Agents read and write the canvas over MCP' },
  { old: 'Rebuilding the approved design in code', now: 'Code (Beta) boards are already React' },
  { old: "Design files locked in someone's cloud", now: 'Plain folders in ~/Documents/chort' },
] as const;

// `before` is what check_design said before Claude's turn; undo brings it back.
export const checkLines = [
  { text: 'Settings / Access: spacing on the 4px scale' },
  { text: 'Helper label: contrast 4.9:1 on surface-2', before: 'Helper label: contrast 3.2:1 on surface-2, needs 4.5:1' },
  { text: 'Save CTA: 40px tall, 14px label' },
] as const;

export const commits = [
  { hash: '9c41e2a', text: 'Claude: make Save primary on Access', when: '2m' },
  { hash: '4b07f13', text: 'Codex: add warm theme to tokens', when: '18m' },
  { hash: 'e1a5d90', text: 'Dee: resolve 3 comments on Landing', when: '1h' },
  { hash: '7f2c6b8', text: 'Gemini CLI: export Tokens to shadcn', when: '3h' },
] as const;

export const files = [
  { name: 'Landing.chort', kind: 'design', note: '8 artboards' },
  { name: 'Settings.chort-code', kind: 'code', note: 'boards/access.board.tsx' },
  { name: 'Tokens.chort', kind: 'design', note: '3 themes' },
] as const;

export const undoSteps = [
  { label: 'Claude turn', detail: 'update_styles, 6 props' },
  { label: 'Claude turn', detail: 'write_html, 1 node' },
  { label: 'Dee', detail: 'moved Save 8px' },
] as const;

export const members = [
  { initials: 'ML', name: 'Mara Lind', email: 'mara@example.com', role: 'Owner' },
  { initials: 'TB', name: 'Theo Brandt', email: 'theo@example.com', role: 'Editor' },
  { initials: 'IO', name: 'Ines Okafor', email: 'ines@example.com', role: 'Viewer' },
] as const;

export const releaseTasks = ['Notarize the DMG', 'Update the changelog', 'Record the launch video'] as const;
