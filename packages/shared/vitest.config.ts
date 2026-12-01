import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary', 'html'],
      include: ['src/**'],
      exclude: ['src/**/*.test.ts', 'src/index.ts', 'src/**/*.d.ts'],
      reportsDirectory: 'coverage',
    },
  },
});
