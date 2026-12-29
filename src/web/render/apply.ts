import type { Doc, Node, Patch, Shader } from '../../shared/types.ts';
import type { MountOptions, ShaderCompileIssue, ShaderPointer } from '../../shared/worker.ts';
import { safeCssValue, safeInline, safeSvg } from '../worker/normalize.ts';
import { themeDeclarations } from '../../shared/tokens.ts';
import { MotionPlayer } from './motion.ts';
import { ShaderPainter } from './shaders.ts';
import { shownState, stateStyles } from '../../shared/states.ts';

export class Renderer {
  doc!: Doc;
  readonly elements = new Map<string, HTMLElement>();
  readonly hosts = new Map<string, HTMLElement>();
  private fontStyle: HTMLStyleElement;
  private assetPrefix = '';
  private editor = false;
  private shaders = new ShaderPainter();
  private motion = new MotionPlayer();
  private preview: { root: string; name?: string } | null = null;
  private themePreview: { root: string; name?: string } | null = null;
  private kids = new Map<string, Set<string>>(); // parent id -> child ids, kept in step with this.doc
  private svgMarkup = new WeakMap<HTMLElement, string>();
  private textMarkup = new WeakMap<HTMLElement, string>();
  private activePage: string | null = null;
  private measuredHeights = new Map<string, number>();

  constructor(readonly container: HTMLElement) {
    this.fontStyle = document.createElement('style');
    document.head.append(this.fontStyle);
  }

  mount(doc: Doc, options: MountOptions = {}): void {
    this.doc = structuredClone(doc);
    this.assetPrefix = options.assetPrefix ?? '';
    this.editor = this.shaders.editor = options.editor ?? false;
    this.clear();
    this.kids.clear();
    for (const node of Object.values(this.doc.nodes)) this.adopt(node.id, node.parent);
    if (options.fontFaces !== undefined) this.setFontFaces(options.fontFaces); // the editor keeps the faces it loaded across files
    for (const node of Object.values(this.doc.nodes)) if (this.isVisibleArtboard(node)) this.createArtboard(node);
    this.updateTokens();
    for (const id of this.hosts.keys()) this.reconcile(id);
  }

  setPage(pageId: string | null): void {
    if (this.activePage === pageId) return;
    this.activePage = pageId;
    if (!this.doc) return;
    for (const id of [...this.hosts.keys()]) if (!this.isVisibleArtboard(this.doc.nodes[id])) this.remove(id);
    for (const page of this.visiblePages()) for (const id of this.kids.get(page) ?? []) {
      const node = this.doc.nodes[id];
      if (this.isVisibleArtboard(node) && !this.hosts.has(id)) { this.createArtboard(node); this.reconcile(id); }
    }
  }

  // Keeps the shared WebGL context and compiled programs for the next mount; dispose() releases them.
  clear(): void {
    this.motion.clear();
    this.shaders.clear();
    for (const id of this.hosts.keys()) this.unloadVideos(this.elements.get(id)!);
    for (const host of this.hosts.values()) host.remove();
    this.elements.clear();
    this.hosts.clear();
    this.measuredHeights.clear();
    this.container.replaceChildren();
  }

  dispose(): void {
    this.clear();
    this.shaders.destroy();
    this.fontStyle.remove();
  }

  apply(patches: Patch[]): void {
    // Only replacing the document or a collection the renderer draws from needs a remount; other root keys (nextId, tokens) update in place.
    if (patches.some(patch => patch.path.length === 0 || patch.path.length === 1 && ['nodes', 'pages'].includes(patch.path[0] as string))) {
      for (const patch of patches) this.patchData(patch);
      this.mount(this.doc, { assetPrefix: this.assetPrefix, fontFaces: this.fontStyle.textContent ?? '', editor: this.editor });
      return;
    }
    const affected = new Set<string>(), deep = new Set<string>(); // deep: a picked state changed, so the whole subtree restyles
    let tokens = false;
    for (const patch of patches) {
      const [head, id] = patch.path;
      if (head === 'nodes' && typeof id === 'string') {
        const previous = this.doc.nodes[id];
        affected.add(id);
        if (previous) affected.add(previous.parent);
        const changed = patch.path.length === 2 && patch.value as Node | undefined;
        if (previous && changed && (previous.type !== changed.type || (previous.tag === 'input') !== (changed.tag === 'input') || (previous.type === 'image' || previous.type === 'video') && Boolean(previous.shader) !== Boolean(changed.shader))) this.remove(id);
        if (previous && (previous.type === 'image' || previous.type === 'video') && patch.path.length === 3 && patch.path[2] === 'shader' && Boolean(previous.shader) !== (patch.op !== 'remove' && Boolean(patch.value))) this.remove(id);
        if (changed) affected.add(changed.parent);
        if (patch.path[2] === 'state' || patch.path[2] === 'component' || patch.path.length === 2 && (changed && (changed.state !== undefined || changed.component) || previous?.state !== undefined || previous?.component)) deep.add(id); // a pick or a boundary changed
      }
      if (head === 'pages' && typeof id === 'string') for (const child of this.kids.get(id) ?? []) affected.add(child);
      if (head === 'tokens' || head === 'themes') tokens = true;
      this.patchData(patch);
      if (head === 'nodes' && typeof id === 'string' && this.doc.nodes[id]) affected.add(this.doc.nodes[id].parent);
    }
    if (tokens) {
      this.updateTokens();
      this.shaders.invalidateStyles();
      for (const node of Object.values(this.doc.nodes)) if (node.theme || this.themePreview?.root === node.id) affected.add(node.id);
    }
    for (const id of affected) if (this.hosts.has(id) && !this.isVisibleArtboard(this.doc.nodes[id])) this.remove(id);
    for (const id of affected) {
      const node = this.doc.nodes[id];
      if (this.isVisibleArtboard(node) && !this.hosts.has(id)) {
        if (this.elements.has(id)) this.remove(id);
        this.createArtboard(node);
      }
    }
    const synced = tokens ? new Set<string>() : null;
    if (tokens) {
      for (const id of affected) {
        const node = this.doc.nodes[id];
        if (node && this.elements.has(id) && !node.shader) this.updateElement(node);
      }
      for (const id of affected) {
        const node = this.doc.nodes[id];
        if (node && this.elements.has(id) && node.shader) { this.updateElement(node); synced!.add(id); }
      }
    } else {
      for (const id of affected) {
        const node = this.doc.nodes[id];
        if (node && this.elements.has(id)) this.updateElement(node);
      }
    }
    for (const id of affected) if (this.doc.nodes[id] || this.hosts.has(id)) this.reconcile(id);
    for (const page of this.visiblePages()) for (const id of this.kids.get(page) ?? []) {
      const node = this.doc.nodes[id];
      if (this.isVisibleArtboard(node) && !this.hosts.has(id)) {
        if (this.elements.has(id)) this.remove(id);
        this.createArtboard(node);
        this.reconcile(id);
      }
    }
    this.restyle(...deep);
    if (tokens) {
      let needsDraw = synced!.size > 1 && [...synced!].some(id => this.doc.nodes[id]?.theme || this.themePreview?.root === id);
      if (!needsDraw) {
        for (const id of this.elements.keys()) if (this.shaders.has(id) && !synced!.has(id)) { needsDraw = true; break; }
      }
      if (needsDraw) this.shaders.drawAll();
    }
  }

  // Shows a main or instance in a state without changing the document (the editor's state preview); it wins over the pick. null ends it.
  previewState(rootId: string | null, name?: string): void {
    const before = this.preview?.root;
    this.preview = rootId ? { root: rootId, name } : null;
    this.restyle(...new Set([before, rootId].filter((id): id is string => !!id)));
  }

  // Shows a node subtree in a token theme without changing the document (theme screenshots). null ends it.
  previewTheme(rootId: string | null, name?: string): void {
    const before = this.themePreview?.root;
    this.themePreview = rootId ? { root: rootId, name } : null;
    this.shaders.invalidateStyles();
    for (const id of new Set([before, rootId].filter((id): id is string => !!id))) {
      const node = this.doc.nodes[id];
      if (node && this.elements.has(id)) this.updateElement(node);
    }
    this.shaders.drawAll();
  }

  private restyle(...ids: string[]): void {
    if (!ids.length) return;
    const found = [...ids];
    for (let i = 0; i < found.length; i++) found.push(...this.kids.get(found[i]) ?? []);
    for (const node of found) if (this.doc.nodes[node]) this.updateElement(this.doc.nodes[node]);
  }

  element(id: string): HTMLElement | null { return this.elements.get(id) ?? null; }
  childNodes(id: string): Node[] {
    return [...this.kids.get(id) ?? []].map(child => this.doc.nodes[child]).sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0);
  }
  setFontFaces(css: string): void { if (this.fontStyle.textContent !== css) this.fontStyle.textContent = css; }
  // A number freezes every shader and move at that time and draws now (exports); null returns to live time and the design at rest.
  // root limits the moves to one board; draw: false leaves the drawing to drawShaders.
  setTime(seconds: number | null, root?: string, draw?: boolean): void {
    if (seconds !== null && draw === false) { this.shaders.setTime(seconds, false); this.setMotion(seconds, root); return; }
    this.setMotion(seconds, root);
    this.shaders.setTime(seconds, draw);
  }
  // Shows the moves under one board (or everywhere) at a time without changing the document; null puts them back to rest.
  // Anything still moving outside that board goes back to rest too, such as a layer dragged off it.
  setMotion(seconds: number | null, root?: string): void {
    for (const [id, el] of this.elements) {
      const node = this.doc.nodes[id];
      if (seconds !== null && node?.motion && (root === undefined || this.within(id, root))) {
        this.motion.seek(node, el, seconds);
        const shader = this.motion.shader(node);
        if (shader) this.shaders.play(id, shader);
      } else this.rest(id);
    }
  }
  private rest(id: string): void {
    const shader = this.doc.nodes[id]?.shader;
    if (this.motion.drop(id) && shader) this.shaders.play(id, shader);
  }
  private within(id: string, root: string): boolean {
    for (let at: string | undefined = id; at; at = this.doc.nodes[at]?.parent) if (at === root) return true;
    return false;
  }
  setPointer(pointer: ShaderPointer | null): void { this.shaders.setPointer(pointer); }
  compileShaders(shaders: Shader[]): ShaderCompileIssue[] {
    const issues: ShaderCompileIssue[] = [];
    shaders.forEach((shader, index) => {
      const result = this.shaders.compile(shader);
      if (!result.ok) issues.push({ index, errors: result.errors });
    });
    return issues;
  }
  setCamera(zoom: number, moving: boolean): void { this.shaders.setCamera(zoom, moving); }
  drawShaders(ratio?: number, nodeId?: string): string[] { return this.shaders.drawAll(ratio, nodeId === undefined ? undefined : this.elements.get(nodeId)); }

  private patchData(patch: Patch): void {
    if (patch.path.length === 0) { this.doc = structuredClone(patch.value as Doc); return; } // the remount rebuilds kids
    const [head, id] = patch.path;
    const before = head === 'nodes' && typeof id === 'string' ? this.doc.nodes[id]?.parent : undefined;
    let owner: any = this.doc;
    const keys = patch.path;
    for (const key of keys.slice(0, -1)) owner = owner[key];
    const key = keys.at(-1)!;
    if (patch.op === 'remove') {
      if (Array.isArray(owner)) owner.splice(Number(key), 1);
      else delete owner[key];
      if (patch.path.length === 2 && typeof id === 'string' && (head === 'nodes' || head === 'pages')) this.kids.delete(id);
    } else if (Array.isArray(owner) && patch.op === 'add') owner.splice(Number(key), 0, structuredClone(patch.value));
    else owner[key] = structuredClone(patch.value);
    const after = head === 'nodes' && typeof id === 'string' ? this.doc.nodes[id]?.parent : undefined;
    if (before !== after) {
      if (before !== undefined) this.kids.get(before)?.delete(id as string);
      if (after !== undefined) this.adopt(id as string, after);
    }
  }

  private adopt(id: string, parent: string): void { (this.kids.get(parent) ?? this.kids.set(parent, new Set()).get(parent)!).add(id); }

  private isArtboard(node: Node): boolean { return node.type === 'frame' && !!this.doc.pages[node.parent]; }

  private isVisibleArtboard(node: Node | undefined): node is Node {
    return !!node && this.isArtboard(node) && (this.activePage === null || node.parent === this.activePage);
  }

  private visiblePages(): string[] {
    return this.activePage === null ? Object.keys(this.doc.pages) : this.doc.pages[this.activePage] ? [this.activePage] : [];
  }

  private createArtboard(node: Node): void {
    const host = document.createElement('div');
    host.dataset.artboardId = node.id;
    host.style.cssText = 'font:initial;color:initial;text-align:initial;letter-spacing:initial;font-synthesis:initial;-webkit-font-smoothing:initial';
    host.style.position = 'absolute';
    for (const name of getComputedStyle(this.container.isConnected ? this.container : document.body)) if (name.startsWith('--')) host.style.setProperty(name, 'initial');
    for (const [name, value] of Object.entries(this.doc.tokens)) if (/^--[a-z][\w-]*$/i.test(name) && safeCssValue(value)) host.style.setProperty(name, value);
    if (this.editor) host.style.contentVisibility = 'auto';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :is([data-layout="flex"], [data-layout="inline-flex"], [data-layout="grid"], [data-layout="inline-grid"]) > [data-kind="svg"] > svg,
      [data-kind="svg"][data-layout="block"] > svg { display: block; }
      [contenteditable="true"] { user-select: text !important; -webkit-user-select: text !important; caret-color: currentColor; }
    `;
    shadow.append(style);
    const element = this.makeElement(node);
    shadow.append(element);
    this.hosts.set(node.id, host);
    this.container.append(host);
    this.updateElement(node, false);
  }

  private makeElement(node: Node): HTMLElement {
    const shadedMedia = (node.type === 'image' || node.type === 'video') && Boolean(node.shader);
    let element: HTMLElement;
    if (shadedMedia) {
      element = document.createElement('div');
      const media = node.type === 'image' ? document.createElement('img') : this.makeVideo();
      media.dataset.shaderSource = 'true';
      media.style.cssText = 'display:block;width:100%;height:100%;object-fit:inherit;object-position:inherit;opacity:0;pointer-events:none;border-radius:inherit';
      element.append(media);
    } else {
      element = node.type === 'image' ? document.createElement('img') : node.type === 'video' ? this.makeVideo() : node.type === 'text' && node.tag === 'input' ? document.createElement('input') : document.createElement('div');
    }
    element.dataset.nodeId = node.id;
    if (node.type === 'svg') element.dataset.kind = 'svg';
    this.elements.set(node.id, element);
    this.updateElement(node);
    return element;
  }

  // Canvas videos are always muted, inline and paused until a preview plays them; the node's flags are for exported code.
  private makeVideo(): HTMLVideoElement {
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'metadata'; video.autoplay = false; video.controls = false;
    return video;
  }

  private updateElement(node: Node, measure = true): void {
    const el = this.elements.get(node.id);
    if (!el) return;
    if (measure && this.editor && this.isArtboard(node) && el.isConnected && el.style.height === 'fit-content') {
      const h = el.offsetHeight;
      if (h > 0) this.measuredHeights.set(node.id, h);
    }
    el.style.cssText = '';
    const activeTheme = this.themePreview?.root === node.id ? this.themePreview.name : node.theme;
    if (activeTheme && this.doc.themes?.[activeTheme]) {
      for (const [name, value] of Object.entries(themeDeclarations(Object.entries(this.doc.tokens), this.doc.themes[activeTheme]))) if (/^--[a-z][\w-]*$/i.test(name) && safeCssValue(value)) el.style.setProperty(name, value);
    } else if (this.themePreview?.root === node.id && this.themePreview.name === undefined) {
      // Explicit preview of "default" overrides an inherited/authored theme on this node.
      for (const [name, value] of Object.entries(this.doc.tokens ?? {})) if (/^--[a-z][\w-]*$/i.test(name) && safeCssValue(value)) el.style.setProperty(name, value);
    }
    const styles = node.states ? stateStyles(node.styles, node.states, shownState(this.doc.nodes, node.id, this.preview)) : node.styles;
    for (const [property, value] of styles) {
      if (!safeCssValue(value, node.type === 'svg')) continue;
      const important = /\s*!important\s*$/i.test(value);
      const css = important ? value.replace(/\s*!important\s*$/i, '') : value;
      el.style.setProperty(property, this.assetPrefix ? css.replace(/url\(\s*(['"]?)\/?assets\/([\w./%-]+)\1\s*\)/gi, (_, _quote: string, path: string) => `url("${this.assetPrefix}${path}")`) : css, important ? 'important' : '');
    }
    if (/^(?:inline-)?(?:flex|grid)$/.test(el.style.display) || node.type === 'svg' && el.style.display === 'block') el.dataset.layout = el.style.display;
    else delete el.dataset.layout;
    if (this.isArtboard(node)) {
      const host = this.hosts.get(node.id);
      if (host) {
        host.style.left = el.style.left || '0px';
        host.style.top = el.style.top || '0px';
        // fit-content tracks el's true border-box (including content-box padding/border) so content-visibility: auto never clips paint.
        host.style.width = /%$/.test(el.style.width) ? el.style.width : 'fit-content';
        host.style.height = /%$/.test(el.style.height) ? el.style.height : 'fit-content';
        if (this.editor) {
          const px = (value: string) => /^[\d.]+px$/.test(value);
          const width = px(el.style.width) ? el.style.width : '1440px';
          const measured = this.measuredHeights.get(node.id);
          const height = px(el.style.height) ? el.style.height : measured ? `${measured}px` : '900px';
          host.style.containIntrinsicSize = `auto ${width} auto ${height}`;
          // content-visibility: auto clips paint to the host, so overflow: visible stays visible; fit-content keeps auto via containIntrinsicSize.
          const sized = px(el.style.width) && (px(el.style.height) || el.style.height === 'fit-content');
          host.style.contentVisibility = sized && el.style.overflow !== 'visible' ? 'auto' : 'visible';
        }
      }
      el.style.left = '';
      el.style.top = '';
      // Host owns the artboard's canvas position; leaving absolute/fixed on el collapses a fit-content host to 0px and clips paint under content-visibility: auto.
      if (el.style.position === 'absolute' || el.style.position === 'fixed') el.style.setProperty('position', 'relative');
      if (!styles.some(([property]) => property === 'background' || property === 'background-color')) el.style.backgroundColor = '#FFFFFF'; // the page colour is the canvas around the boards, so a bare board stays visible on it
    }
    // Unchanged content is left alone, so a style change keeps a text selection and does not reload an image.
    if (node.type === 'text' && el instanceof HTMLInputElement) { el.type = node.inputType ?? 'text'; el.placeholder = node.placeholder ?? ''; }
    else if (node.type === 'text') {
      // An active edit keeps its draft and caret until the persisted text itself changes, e.g. on a colour-only update from an agent.
      const html = safeInline(node.text ?? ''), changed = this.textMarkup.get(el) !== html;
      this.textMarkup.set(el, html);
      if (changed || !el.isContentEditable && el.innerHTML !== html) el.innerHTML = html;
    }
    if (node.type === 'svg') {
      const html = safeSvg(node.svg ?? ''), width = !!(el.style.width || el.style.minWidth || el.style.maxWidth), height = !!(el.style.height || el.style.minHeight || el.style.maxHeight);
      const key = `${width},${height},${html}`; // the root <svg> gets inline sizes below, so innerHTML cannot be compared directly
      if (this.svgMarkup.get(el) !== key) {
        this.svgMarkup.set(el, key);
        el.innerHTML = html;
        const svg = el.querySelector('svg');
        if (svg) {
          if (width) svg.style.width = '100%';
          if (height) svg.style.height = '100%';
        }
      }
    }
    let mediaEl: HTMLImageElement | HTMLVideoElement | null = null;
    let depthUrl = '';
    if (node.type === 'image') {
      const img = el instanceof HTMLImageElement ? el : el.querySelector<HTMLImageElement>(':scope > img[data-shader-source]');
      if (img) {
        const src = node.src && /^(?:assets\/|\/assets\/)/.test(node.src) && !node.src.includes('..') ? this.assetUrl(node.src) : '';
        if ((img.getAttribute('src') ?? '') !== src) { if (src) img.src = src; else img.removeAttribute('src'); }
        img.decoding = 'async';
        img.alt = node.alt ?? (src ? node.name : '');
        mediaEl = img;
      }
      if (node.depthSrc && /^(?:assets\/|\/assets\/)/.test(node.depthSrc) && !node.depthSrc.includes('..')) {
        depthUrl = this.assetUrl(node.depthSrc);
      }
    }
    if (node.type === 'video') {
      const video = el instanceof HTMLVideoElement ? el : el.querySelector<HTMLVideoElement>(':scope > video[data-shader-source]');
      if (video) {
        const src = node.src && /^(?:assets\/|\/assets\/)/.test(node.src) && !node.src.includes('..') ? this.assetUrl(node.src) : '';
        if ((video.getAttribute('src') ?? '') !== src) { if (src) video.src = src; else { video.removeAttribute('src'); video.load(); } }
        video.loop = node.video?.loop === true;
        mediaEl = video;
      }
    }
    const shader = this.motion.shader(node) ?? node.shader; // an edit while it plays keeps the moving controls where they are
    if (node.type === 'frame') this.shaders.sync(node.id, el, shader);
    else if (node.type === 'image' || node.type === 'video') this.shaders.sync(node.id, el, shader, mediaEl, depthUrl || null);
  }

  private assetUrl(src: string): string {
    return this.assetPrefix && src.startsWith('assets/') ? `${this.assetPrefix}${src.slice(7)}` : src;
  }

  private reconcile(id: string): void {
    const parent = this.elements.get(id);
    if (!parent) return;
    const children = this.childNodes(id);
    const wanted = new Set(children.map(node => node.id));
    const first = this.shaders.has(id) ? 1 : 0; // the shader canvas stays the first child
    for (const child of Array.from(parent.children)) {
      const childId = (child as HTMLElement).dataset.nodeId;
      if (!childId || wanted.has(childId)) continue;
      // Moved to another rendered parent: that parent's reconcile in this apply adopts the same element, keeping video and shader state.
      const moved = this.doc.nodes[childId];
      if (moved && this.elements.get(childId) === child && this.elements.has(moved.parent)) continue;
      if (this.elements.get(childId) === child) this.remove(childId);
      else child.remove();
    }
    children.forEach((node, index) => {
      let el = this.elements.get(node.id);
      const fresh = !el;
      if (!el) el = this.makeElement(node);
      else if (el.parentNode && el.parentNode !== parent) for (const moved of [el, ...el.querySelectorAll<HTMLElement>('[data-node-id]')]) this.rest(moved.dataset.nodeId!);
      if (parent.children[index + first] !== el) parent.insertBefore(el, parent.children[index + first] ?? null);
      // An existing child's own children changed only if the patch touched it, and then apply() reconciles it directly.
      if (fresh) this.reconcile(node.id);
    });
  }

  private unloadVideos(el: HTMLElement): void {
    for (const video of [el, ...el.querySelectorAll('video')]) if (video instanceof HTMLVideoElement) { video.pause(); video.removeAttribute('src'); video.load(); }
  }

  private remove(id: string): void {
    const el = this.elements.get(id);
    if (this.editor && this.hosts.has(id)) {
      if (this.doc.nodes[id]) {
        const h = el?.offsetHeight ?? 0;
        if (h > 0) this.measuredHeights.set(id, h);
      } else this.measuredHeights.delete(id);
    }
    if (el) {
      this.unloadVideos(el);
      for (const child of Array.from(el.querySelectorAll('[data-node-id]'))) { this.elements.delete((child as HTMLElement).dataset.nodeId!); this.motion.drop((child as HTMLElement).dataset.nodeId!); this.shaders.drop((child as HTMLElement).dataset.nodeId!); }
      this.motion.drop(id);
      this.shaders.drop(id);
      el.remove();
      this.elements.delete(id);
    }
    this.hosts.get(id)?.remove();
    this.hosts.delete(id);
  }


  private updateTokens(): void {
    for (const host of this.hosts.values()) {
      for (let index = host.style.length - 1; index >= 0; index--) if (host.style[index].startsWith('--')) host.style.setProperty(host.style[index], 'initial');
      for (const [name, value] of Object.entries(this.doc.tokens ?? {})) if (/^--[a-z][\w-]*$/i.test(name) && safeCssValue(value)) host.style.setProperty(name, value);
    }
  }
}
