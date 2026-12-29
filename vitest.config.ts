import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
  },
  resolve: {
    alias: {
      '@kairo/shared': path.resolve(rootDir, 'shared/src/index.ts'),
      '@': path.resolve(rootDir, 'frontend/src'),
    },
  },
  test: {
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      all: true,
      include: ['shared/src/**/*.ts', 'backend/src/**/*.ts', 'frontend/src/**/*.{ts,tsx}'],
      exclude: [
        '**/*.d.ts',
        '**/types/**',
        'backend/src/server.ts',
        'backend/src/scripts/**',
        'frontend/src/app/**/layout.tsx',
        'frontend/src/app/**/loading.tsx',
        'frontend/src/app/**/not-found.tsx',
      ],
      thresholds: {
        lines: 80,
        branches: 75,
      },
    },
    projects: [
      {
        test: {
          name: 'unit-shared',
          environment: 'node',
          include: ['tests/unit/shared/**/*.test.ts'],
        },
        resolve: {
          alias: {
            '@kairo/shared': path.resolve(rootDir, 'shared/src/index.ts'),
          },
        },
      },
      {
        test: {
          name: 'unit-backend',
          environment: 'node',
          include: ['tests/unit/backend/**/*.test.ts'],
          setupFiles: ['tests/setup/backend.unit.ts'],
        },
        resolve: {
          alias: {
            '@kairo/shared': path.resolve(rootDir, 'shared/src/index.ts'),
          },
        },
      },
      {
        esbuild: {
          jsx: 'automatic',
        },
        test: {
          name: 'unit-frontend',
          environment: 'jsdom',
          include: ['tests/unit/frontend/**/*.test.{ts,tsx}'],
          setupFiles: ['tests/setup/frontend.unit.ts'],
        },
        resolve: {
          alias: {
            '@kairo/shared': path.resolve(rootDir, 'shared/src/index.ts'),
            '@': path.resolve(rootDir, 'frontend/src'),
          },
        },
      },
      {
        test: {
          name: 'integration',
          environment: 'node',
          include: ['tests/integration/**/*.test.ts'],
          setupFiles: ['tests/setup/integration.ts'],
          fileParallelism: false,
          testTimeout: 25000,
          hookTimeout: 25000,
        },
        resolve: {
          alias: {
            '@kairo/shared': path.resolve(rootDir, 'shared/src/index.ts'),
          },
        },
      },
    ],
  },
});
