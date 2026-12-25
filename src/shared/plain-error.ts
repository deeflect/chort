// What the app shows a person when something fails: no paths, no codes, no JSON.
const CODES: Record<string, string> = {
  ENAMETOOLONG: 'That name is too long. Try a shorter one.',
  ENOENT: 'That file isn’t there anymore. It may have been moved or deleted.',
  EEXIST: 'Something with that name already exists.',
  EACCES: 'chort isn’t allowed to change that file. Check its permissions.',
  EPERM: 'chort isn’t allowed to change that file. Check its permissions.',
  EROFS: 'That disk is read-only.',
  ENOSPC: 'The disk is full.',
};
type Issue = { code?: string; origin?: string; maximum?: number | bigint; path?: PropertyKey[]; message?: string };

export function plainError(error: unknown): string {
  const { code, syscall, issues, message } = (error ?? {}) as { code?: unknown; syscall?: string; issues?: unknown; message?: string };
  if (typeof code === 'string' && CODES[code] && !syscall?.startsWith('spawn')) return CODES[code];
  if (Array.isArray(issues) && issues.length) {
    const issue = issues[0] as Issue;
    if (issue.code === 'too_big' && issue.origin === 'string') return `That text is too long. The limit is ${Number(issue.maximum).toLocaleString('en-US')} characters.`;
    return `${issue.path?.length ? `${issue.path.map(String).join('.')}: ` : ''}${issue.message ?? 'Invalid value'}`;
  }
  return message ?? String(error);
}
