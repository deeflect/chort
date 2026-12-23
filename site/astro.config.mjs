import { execFileSync } from 'node:child_process';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import { satteri } from '@astrojs/markdown-satteri';

// Wide tables scroll inside .table-scroll on narrow screens, as the old pandoc pages had them.
const tableScroll = { name: 'table-scroll', element: { filter: ['table'], visit: (node, ctx) => ctx.wrapNode(node, { raw: '<div class="table-scroll"></div>' }) } };
// Off-site links in the prose open in a new tab and carry the hover arrow (.ext).
const external = { name: 'external-links', element: { filter: ['a'], visit: (node, ctx) => {
  const href = String(node.properties.href ?? '');
  if (!/^https?:\/\//.test(href) || new URL(href).hostname === 'chort.design') return;
  ctx.setProperty(node, 'className', ['ext']); ctx.setProperty(node, 'target', '_blank'); ctx.setProperty(node, 'rel', ['noopener']);
} } };

// The marketing site. Pages build to dist/<path>.html (no trailing slash, as the URLs were); Portless passes PORT in dev.
// cf builds the static pages with Astro. Bundle the custom Worker alongside them.
const cloudflareWorker = {
  name: 'cloudflare-worker',
  hooks: {
    'astro:build:done'() {
      if (process.env.CLOUDFLARE_CF_AUTH === 'true') {
        execFileSync('cf-wrangler', ['build'], { stdio: 'inherit' });
      }
    },
  },
};

export default defineConfig({
  site: 'https://chort.design',
  outDir: './dist',
  trailingSlash: 'never',
  build: { format: 'file' },
  integrations: [react(), cloudflareWorker],
  markdown: { syntaxHighlight: false, processor: satteri({ features: { smartPunctuation: false }, hastPlugins: [tableScroll, external] }) },
  devToolbar: { enabled: false },
  server: { port: Number(process.env.PORT) || 4321 },
  vite: { server: { fs: { allow: ['..'] } } }, // the landing imports the app's tokens, glyph engine and design/mark
});
