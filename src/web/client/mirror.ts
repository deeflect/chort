import type { Doc, Patch } from '../../shared/types.ts';
import type { MountOptions } from '../../shared/worker.ts';
import { Renderer } from '../render/apply.ts';

export class ClientMirror {
  readonly renderer: Renderer;
  rev = 0;
  file = '';
  constructor(container: HTMLElement) { this.renderer = new Renderer(container); }
  snapshot(file: string, doc: Doc, rev: number, options?: MountOptions): void {
    this.file = file;
    this.rev = rev;
    this.renderer.mount(doc, { assetPrefix: `/files/${encodeURIComponent(file)}/assets/`, ...options, editor: true });
  }
  commit(rev: number, patches: Patch[]): boolean {
    if (rev !== this.rev + 1) return false;
    this.renderer.apply(patches);
    this.rev = rev;
    return true;
  }
  clear(): void {
    this.file = '';
    this.rev = 0;
    this.renderer.clear();
  }
  dispose(): void {
    this.file = '';
    this.rev = 0;
    this.renderer.dispose();
  }
}
