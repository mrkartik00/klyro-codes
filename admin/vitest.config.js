import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Same automatic JSX runtime as the Vite build, so components render under test.
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.{js,jsx}'],
  },
});
