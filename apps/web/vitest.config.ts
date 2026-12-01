import { defineConfig } from 'vitest/config'

// Unit tests of server code that needs no framework; the app's own Vite plugins stay out.
export default defineConfig({
  // `@/` is `src/`, as in the app.
  resolve: { tsconfigPaths: true },
  test: {
    include: ['src/**/*.test.ts'],
  },
})
