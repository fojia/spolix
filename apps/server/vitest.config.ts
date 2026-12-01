import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 15000,
    // Cleanup truncates the whole schema; CREATE/DROP DATABASE in migration tests can
    // checkpoint PostgreSQL and make an otherwise quick truncate exceed Vitest's 10s default.
    hookTimeout: 30000,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary', 'html'],
      include: ['src/**'],
      // schema.ts is declarative Drizzle table metadata; its uncovered entries are mostly ORM
      // reference thunks rather than executable behavior.
      exclude: ['src/**/*.test.ts', 'src/index.ts', 'src/**/*.d.ts', 'src/db/schema.ts'],
      reportsDirectory: 'coverage',
      thresholds: { lines: 90, functions: 90, statements: 91, branches: 78 },
    },
  },
});
