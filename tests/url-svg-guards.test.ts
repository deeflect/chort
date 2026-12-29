import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAssets } from '../src/core/assets.ts';
import { createIcons } from '../src/core/icons.ts';
import { assertPublicUrl } from '../src/core/network.ts';
import { createWorkerManager } from '../src/core/worker/bridge.ts';
import { createStore } from '../src/core/doc/store.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import type { Actor } from '../src/shared/types.ts';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function workspace() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-guards-')));
  dirs.push(root);
  const file = join(root, 'Guards.chort');
  await mkdir(file);
  return { root, file };
}

describe('remote URL address filter', () => {
  it('refuses private, mapped, tunnelled and reserved addresses and still allows public ones', async () => {
    const refused = [
      'http://[::ffff:127.0.0.1]/', 'http://[::127.0.0.1]/', 'http://[fe80::1]/', 'http://[febf::1]/', 'http://[fc00::1]/', 'http://[fd12::1]/',
      'http://169.254.169.254/latest/meta-data/', 'http://[fd00:ec2::254]/', 'http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/',
      'http://[::1]/', 'http://[::]/', 'http://[2::1]/', 'http://[300::1]/', 'http://[2002:7f00:1::1]/', 'http://[2002:a9fe:a9fe::1]/',
      'http://[2001::1]/', 'http://[2001:db8::1]/', 'http://[2001:2::1]/', 'http://[64:ff9b::7f00:1]/',
    ];
    for (const url of refused) await expect(assertPublicUrl(new URL(url)), url).rejects.toThrow('Private network URL');
    for (const url of ['http://93.184.215.14/', 'https://[2606:4700:4700::1111]/', 'https://[2001:4860:4860::8888]/']) await expect(assertPublicUrl(new URL(url)), url).resolves.toHaveLength(1);
    await expect(assertPublicUrl(new URL('https://example.test/'), undefined, async () => ['2002:a9fe:a9fe::1'])).rejects.toThrow('Private network URL');
  });

  it('refuses an image redirect to a tunnelled private address', async () => {
    const { root, file } = await workspace();
    const requested: string[] = [];
    const assets = createAssets({ root, resolveHost: async () => ['93.184.215.14'], fetch: (async (url: string | URL) => {
      requested.push(String(url));
      return new Response(null, { status: 302, headers: { location: 'http://[2002:a9fe:a9fe::1]/latest/meta-data/' } });
    }) as never });
    await expect(assets.ingest('https://cdn.example.test/logo.png', file)).rejects.toThrow('Private network URL');
    expect(requested).toEqual(['https://cdn.example.test/logo.png']);
  });

  it("refuses snapshots of chort's own server under any loopback name, before starting a browser", async () => {
    let launched = 0;
    const workers = createWorkerManager({ baseUrl: 'http://127.0.0.1:4117', launch: (async () => { launched++; throw Error('no browser in this test'); }) as never });
    for (const url of ['http://127.0.0.1:4117/', 'http://localhost:4117/api/files', 'http://[::1]:4117/', 'http://chort.localhost:4117/']) {
      await expect(workers.snapshot(url, 1440), url).rejects.toThrow("chort's own server");
      await expect(workers.digest(url, 1440), url).rejects.toThrow("chort's own server");
      await expect(workers.captureUrl(url, 1440), url).rejects.toThrow("chort's own server");
    }
    expect(launched).toBe(0);
    // Another local dev server is still allowed through to the browser.
    await expect(workers.captureUrl('http://127.0.0.1:5173/', 1440)).rejects.toThrow('no browser in this test');
  });
});

describe('SVG sanitizer', () => {
  const ingest = async (svg: string) => {
    const { root, file } = await workspace();
    const assets = createAssets({ root });
    return readFile((await assets.ingestBytes(Buffer.from(svg), file, 'image/svg+xml')).path, 'utf8');
  };

  it('strips scripts, handlers, javascript links, external use and foreignObject, and keeps a normal icon unchanged', async () => {
    const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>';
    expect(await ingest(icon)).toBe(icon);
    const dirty = await ingest('<svg viewBox="0 0 4 4" onload="alert(1)"><script>alert(1)</script><a xlink:href=" jAvAscript:alert(1)"><rect ONCLICK="alert(1)" width="4" height="4"/></a><use href="https://evil.test/x.svg#a"/><foreignObject><div>x</div></foreignObject></svg>');
    expect(dirty).not.toMatch(/script|onload|onclick|javascript|evil\.test|foreignObject/i);
    expect(dirty).toContain('<rect width="4" height="4"/>');
  });

  it('drops animations that set event handlers', async () => {
    for (const anim of ['<set attributeName="onclick" to="alert(1)"/>', "<animate attributeName='onmouseover' values='alert(1)'/>", '<set attributeName=onload to="alert(1)"/>']) {
      expect(await ingest(`<svg viewBox="0 0 4 4"><rect width="4" height="4">${anim}</rect></svg>`), anim).not.toMatch(/attributeName|alert/);
    }
  });

  it('refuses tags whose quoted values hide < or >', async () => {
    for (const svg of [
      '<svg viewBox="0 0 4 4"><rect onclick="alert(1)" title="<x>" width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><a href="javascript:alert(1)" title="<b>"><rect width="4" height="4"/></a></svg>',
      '<svg viewBox="0 0 4 4"><a title=">" onload="alert(1)"><rect width="4" height="4"/></a></svg>',
    ]) await expect(ingest(svg), svg).rejects.toThrow('Unsupported image or video');
  });

  it('drops a tag that is not well-formed XML, such as a slash before an attribute, and keeps self-closing, namespaced and CDATA markup', async () => {
    for (const svg of [
      '<svg viewBox="0 0 4 4"><g/onload=x><rect width="4" height="4"/></g></svg>',
      '<svg viewBox="0 0 4 4"><g/onload="x"/><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><rect/x="1"/onclick=x /><rect width="4" height="4"/></svg>',
    ]) expect(await ingest(svg), svg).not.toMatch(/onload|onclick/);
    await expect(ingest('<svg/onload=x viewBox="0 0 4 4"><rect width="4" height="4"/></svg>')).rejects.toThrow('Unsupported image or video');
    const kept = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 4 4"><title><![CDATA[Logo & mark]]></title><g/><circle/><use xlink:href="#a"/><svg:rect width="4"/><!-- gone --></svg>';
    expect(await ingest(kept)).toBe(kept.replace('<!-- gone -->', ''));
  });

  it('drops an XML declaration that holds a >, which an HTML parser would end early, and keeps an ordinary one', async () => {
    for (const svg of [
      '<svg viewBox="0 0 4 4"><?xml a="?" ><img src=x onerror=x>?><rect width="4" height="4"/></svg>',
      '<?xml version="1.0"><g onload=x>?><svg viewBox="0 0 4 4"><rect width="4" height="4"/></svg>',
    ]) expect(await ingest(svg), svg).not.toMatch(/onerror|onload|<img/);
    const kept = '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>';
    expect(await ingest(kept)).toBe(kept);
  });

  it('removes imports and remote urls hidden by CSS escapes or comments', async () => {
    const out = await ingest('<svg viewBox="0 0 4 4"><style>@\\69 mport url(https://evil.test/a.css); @/**/import "https://evil.test/b.css"; rect { fill: u\\72 l(https://evil.test/c) } a { content: "\\3c/style\\3e" }</style><rect style="fill:u\\72 l(https://evil.test/d)" width="4" height="4"/></svg>');
    expect(out).not.toMatch(/evil\.test|import|<\/style>.*<\/style>/i);
  });

  it('cleans CDATA styles with the same CSS rules and keeps the output well-formed XML', async () => {
    const wellFormed = (svg: string) => execFileSync('xmllint', ['--noout', '-'], { input: svg, stdio: ['pipe', 'pipe', 'pipe'] });
    const kept = await ingest('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><style type="text/css"><![CDATA[ .st0{fill:#E30613;} .a > rect { content: "&" } ]]></style><rect class="st0" width="4" height="4"/></svg>');
    expect(() => wellFormed(kept)).not.toThrow();
    expect(kept).toContain('.st0{fill:#E30613;}');
    expect(kept).toContain('.a > rect');
    for (const svg of [
      '<svg viewBox="0 0 4 4"><style><![CDATA[@import url(https://evil.test/a.css); rect { fill: url(https://evil.test/b) }]]></style><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><style>@imp<![CDATA[]]>ort "https://evil.test/c.css"; rect { fill: u<![CDATA[rl(https://evil.test/d)]]> }</style><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><style><![CDATA[ x{} </style><script>alert(1)</script><style> ]]></style><rect width="4" height="4"/></svg>',
    ]) {
      const out = await ingest(svg);
      expect(() => wellFormed(out), out).not.toThrow();
      expect(out, svg).not.toMatch(/evil\.test|import|script|alert/i);
    }
    // CDATA outside a style element is text, so markup hidden in it is refused rather than passed through.
    await expect(ingest('<svg viewBox="0 0 4 4"><title><![CDATA[<script>alert(1)</script>]]></title></svg>')).rejects.toThrow('Unsupported image or video');
    const title = await ingest('<svg viewBox="0 0 4 4"><title><![CDATA[Logo & mark]]></title><rect width="4" height="4"/></svg>');
    expect(() => wellFormed(title)).not.toThrow();
    expect(title).not.toMatch(/script/i);
  });

  it('keeps escaped ]]> and </style> inside CDATA well-formed, and an Illustrator CDATA style unchanged', async () => {
    const wellFormed = (svg: string) => execFileSync('xmllint', ['--noout', '-'], { input: svg, stdio: ['pipe', 'pipe', 'pipe'] });
    for (const svg of [
      '<svg viewBox="0 0 4 4"><style><![CDATA[ a{fill:red} ]]]]><![CDATA[> b{} ]]></style><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><style><![CDATA[ /* </style> */ rect{fill:red} ]]></style><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><style>a{content:"&#93;&#93;&#62;"}</style><rect width="4" height="4"/></svg>',
    ]) {
      const out = await ingest(svg);
      expect(() => wellFormed(out), out).not.toThrow();
      expect(out).toContain('<rect width="4" height="4"/>');
    }
    const illustrator = '<?xml version="1.0" encoding="utf-8"?><svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><style type="text/css"><![CDATA[ .st0{fill:#E30613;} .a > rect { content: "R&D" } ]]></style><rect class="st0" width="4" height="4"/></svg>';
    expect(await ingest(illustrator)).toBe('<?xml version="1.0" encoding="utf-8"?><svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><style type="text/css"> .st0{fill:#E30613;} .a > rect { content: "R&amp;D" } </style><rect class="st0" width="4" height="4"/></svg>');
  });

  it('removes url( and @import hidden by numeric character references', async () => {
    for (const svg of [
      '<svg viewBox="0 0 4 4"><style>&#64;import &#117;rl(https://evil.test/a.css)</style><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><style>&#x40;import "https://evil.test/b.css"; rect { fill: &#x75;rl(https://evil.test/c) }</style><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><style>rect { fill: &#117rl(https://evil.test/d) }</style><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><style>rect { fill: &#38;#117;rl(https://evil.test/e) }</style><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><rect style="fill:&#117;rl(https://evil.test/g)" fill="&#117;rl(https://evil.test/h)" stroke="&#X75;rl(https://evil.test/i)" width="4" height="4"/></svg>',
    ]) {
      const out = await ingest(svg);
      expect(out, svg).not.toMatch(/evil\.test|import|&#/i);
      expect(out).toContain('width="4" height="4"/>');
    }
    // A CSS escape that spells a reference stays inert text instead of a reference the XML parser would decode.
    const escaped = await ingest('<svg viewBox="0 0 4 4"><style>a { fill: \\26#117;rl(https://evil.test/f) }</style><rect width="4" height="4"/></svg>');
    expect(escaped).toContain('fill: &amp;#117;rl(');
    expect(escaped).not.toMatch(/&#/);
  });

  it('refuses a long chain of numeric references quickly instead of decoding it once per link', async () => {
    for (const svg of [
      '<svg viewBox="0 0 4 4"><rect fill="&#38;#38;#38;#38;#38;#117;rl(https://evil.test/a)" width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><style>rect { fill: &#38;#38;#38;#38;#38;#117;rl(https://evil.test/b) }</style><rect width="4" height="4"/></svg>',
    ]) await expect(ingest(svg), svg).rejects.toThrow('Unsupported image or video');
    const hostile = `<svg viewBox="0 0 4 4"><rect fill="&#38;${'#38;'.repeat(512 * 1024)}x" width="4" height="4"/></svg>`;
    expect(hostile.length).toBeGreaterThan(2 * 1024 * 1024);
    const started = performance.now();
    await expect(ingest(hostile)).rejects.toThrow('Unsupported image or video');
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('keeps ordinary &#38;, &#x26; and &amp; in text, attributes and links as before', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 4 4"><a href="#a&#38;b"><text data-x="R&#38;#38;D">A&#38;B &#x26; C &amp; D</text></a><use xlink:href="#a"/><rect aria-label="R&amp;D &#x26; Co" width="4" height="4"/><style>a { content: "&#38;#38;" }</style></svg>';
    expect(await ingest(svg)).toBe('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 4 4"><a><text data-x="R&#38;#38;D">A&#38;B &#x26; C &amp; D</text></a><use xlink:href="#a"/><rect aria-label="R&amp;D &#x26; Co" width="4" height="4"/><style>a { content: "&amp;" }</style></svg>');
  });

  it('drops references to characters XML forbids from text, and keeps valid ones and ordinary emoji', async () => {
    const out = await ingest('<svg viewBox="0 0 4 4"><title>smile &#xD83D;&#xDE00; &#0; x&#x110000;y &#1114112;</title><text>a&#x1;b</text><text>ok &#x1F600; &#128512; &#160;&#xA;&#9;😀 &#xE000;&#38;#0;</text></svg>');
    expect(out).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><title>smile &#x1F600;  xy </title><text>ab</text><text>ok &#x1F600; &#128512; &#160;&#xA;&#9;😀 &#xE000;&#38;#0;</text></svg>');
    // what is written out must be accepted by an XML parser
    execFileSync('xmllint', ['--noout', '-'], { input: out });
  });

  it('keeps a surrogate pair written as two references as one character, hex or decimal', async () => {
    const out = await ingest('<svg viewBox="0 0 4 4"><text>&#x41;&#xD83D;&#xDE00;&#55357;&#56832;&#xd83d;&#65;&#xDE00;</text></svg>');
    expect(out).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><text>&#x41;&#x1F600;&#x1F600;&#65;</text></svg>');
    execFileSync('xmllint', ['--noout', '-'], { input: out });
  });

  it('drops an attribute whose reference names a character XML forbids', async () => {
    const out = await ingest('<svg viewBox="0 0 4 4"><rect data-x="a&#0;b" aria-label="x&#x1;" fill="red" width="4" height="4"/></svg>');
    expect(out).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect fill="red" width="4" height="4"/></svg>');
  });

  it('handles > inside CDATA without splitting, rejects markup or unclosed CDATA, and gates CSS hex escapes by isXmlChar', async () => {
    const wellFormed = (svg: string) => execFileSync('xmllint', ['--noout', '-'], { input: svg, stdio: ['pipe', 'pipe', 'pipe'] });
    const validCdata = await ingest('<svg viewBox="0 0 4 4"><title><![CDATA[1 > 0 & 2 > 1]]></title><script><![CDATA[if (a > b && c < d) alert(1);]]></script><rect width="4" height="4"/></svg>');
    expect(() => wellFormed(validCdata)).not.toThrow();
    expect(validCdata).toContain('<![CDATA[1 > 0 & 2 > 1]]>');
    expect(validCdata).not.toMatch(/script|alert/i);

    // Markup hidden after `>` inside non-style CDATA, parser-differential `</script>` / `</script/>` inside CDATA, synthesized `]]>` after XML char filtering, or unclosed CDATA must all be refused.
    for (const bad of [
      '<svg viewBox="0 0 4 4"><title><![CDATA[1 > 0 <script>alert(1)</script>]]></title><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><title><![CDATA[unclosed > text</title><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><script><![CDATA[x > y; </script><img src=x onerror=alert(1)>]]></script><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><script><![CDATA[x > y; </script/><img src=x onerror=alert(1)>]]></script><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><title><![CDATA[]]\x01>foo]]></title><rect width="4" height="4"/></svg>',
      '<svg viewBox="0 0 4 4"><title><![CDATA[]]\x00><script>alert(1)</script>]]></title><rect width="4" height="4"/></svg>',
    ]) {
      await expect(ingest(bad), bad).rejects.toThrow('Unsupported image or video');
    }

    // Invalid XML code points in CSS hex escapes (\0, control chars, surrogates, \fffe, \ffff) are dropped without emitting U+FFFD or breaking URL/@import stripping.
    const cssEscapes = await ingest('<svg viewBox="0 0 4 4"><style>@\\0 import "https://evil.test/a.css"; rect { content: "a\\0 b\\1 c\\d800 d\\dfff e\\fffe f\\ffff g\\1f600 h"; fill: u\\0 rl(https://evil.test/b) }</style><rect style="content:\'\\d83d\';fill:red" width="4" height="4"/></svg>');
    expect(() => wellFormed(cssEscapes)).not.toThrow();
    expect(cssEscapes).not.toContain('\uFFFD');
    expect(cssEscapes).not.toContain('\x00');
    expect(cssEscapes).not.toMatch(/evil\.test|import/i);
    expect(cssEscapes).toContain('abcdefg😀h');
  });
});

it('sanitizes remote Iconify bodies like uploaded SVG files', async () => {
  const { root } = await workspace();
  const body = '<foreignObject><iframe src="javascript:alert(1)"/></foreignObject><a xlink:href="javascript:alert(1)"><path d="M0 0h24"/></a><use href="https://evil.test/x.svg#a"/><set attributeName="onclick" to="alert(1)"/><style>@import url(https://evil.test/a.css)</style><script>alert(1)</script><path d="M1 1" onclick="alert(1)"/>';
  const icons = createIcons({ root, fetch: (async () => Response.json({ icons: { evil: { body } } })) as never });
  const [icon] = (await icons.lookup({ icons: ['zz:evil'] })).icons;
  expect(icon.svg).not.toMatch(/foreignObject|iframe|javascript|evil\.test|attributeName|script|onclick/i);
  expect(icon.svg).toContain('<path d="M0 0h24"/>');
});

it('keeps the underlying error on an undo refusal', async () => {
  const agent: Actor = { kind: 'agent', id: 'a1', name: 'Agent' };
  const human: Actor = { kind: 'human', id: 'local', name: 'You' };
  const store = createStore({ file: 'test.chort', doc: emptyDoc() });
  await store.commit(agent, 'setup', { name: 'addPage', args: { name: 'Page' } });
  const page = Object.keys(store.snapshot().pages)[0];
  // Undoing the person's frame would orphan the agent's text inside it, which only validation catches.
  await store.commit(human, 'p', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'F', styles: [] }] } });
  const [frame] = Object.keys(store.snapshot().nodes);
  await store.commit(agent, 'a', { name: 'insertNodes', args: { parent: frame, nodes: [{ type: 'text', name: 'T', styles: [], text: 'Hi' }] } });
  const refusal = await store.undo().catch((error: Error) => error);
  expect(refusal).toBeInstanceOf(Error);
  expect((refusal as Error).message).toBe("Can't undo: an agent changed the same layers since. Use History to step back.");
  expect((refusal as Error).cause).toBeInstanceOf(Error);
});
