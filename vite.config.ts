import { configDefaults, defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  root: 'src/web',
  base: './', // relative asset URLs: desktop.html loads from file://; every page sits at the server root, so http is unchanged
  test: { fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000, exclude: [...configDefaults.exclude, '.claude/**', 'release/**', 'bench/**'] },
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
    rollupOptions: { input: [resolve('src/web/index.html'), resolve('src/web/dev.html'), resolve('src/web/worker.html'), resolve('src/web/desktop.html')] },
  },
});
