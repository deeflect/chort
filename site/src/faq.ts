// One source for the landing's visible FAQ and its FAQPage JSON-LD, so the two never drift.
export const faq = [
  {
    q: 'Is chort free, and is there an MCP call limit?',
    a: 'chort is $0 and open source under AGPL-3.0. There is no call cap and no credit meter: your agent talks to the app on your own Mac, so nothing is counted or billed.',
  },
  {
    q: 'Do I need an account?',
    a: 'No. There is no sign-up, login or server. Download the DMG from GitHub Releases or install it with Homebrew (brew install --cask deeflect/tap/chort) and connect your agent.',
  },
  {
    q: 'Is the output real HTML and React?',
    a: 'Yes. Design boards are real HTML and CSS laid out by Chromium, and Code (Beta) boards are live React 19 with Tailwind v4. Agents can export JSX, Tailwind classes or a shadcn handoff.',
  },
  {
    q: 'Does it work with Claude Code and Codex?',
    a: 'Yes. Claude Code, Codex, Antigravity, Grok Build, OpenCode, Gemini CLI and any other MCP client connect to the local server. The core profile is 44 tools in about 6k tokens of context.',
  },
  {
    q: 'Is there a Windows or Linux version?',
    a: 'Not yet. chort runs on macOS with Apple silicon only, and there is no web version or multiplayer.',
  },
  {
    q: 'Where are my files stored?',
    a: 'In plain folders in ~/Documents/chort on your disk. Nothing syncs to a cloud, so Git can be your history and your backup.',
  },
];
