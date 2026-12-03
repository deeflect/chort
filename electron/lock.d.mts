export function parseWorkspaceLock(raw: string): { pid: number; name: string } | null;
export function acquireWorkspaceLock(lock: string, pid: number, name: string): { pid: number; name: string } | null;
export function releaseWorkspaceLock(lock: string, pid: number): void;
