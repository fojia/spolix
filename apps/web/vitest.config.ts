import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.ts';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      coverage: {
        provider: 'v8',
        reporter: ['text-summary', 'json-summary', 'html'],
        include: ['src/**'],
        exclude: ['src/**/*.test.ts', 'src/index.ts', 'src/**/*.d.ts'],
        reportsDirectory: 'coverage',
      },
    },
  }),
);
