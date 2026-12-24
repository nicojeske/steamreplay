import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Only the app's own tests: agent worktrees under .claude/ hold copies of src/.
    include: ["src/**/*.test.{ts,tsx}"],
    // tokens.test.ts reads the style sheet; without this it gets an empty one.
    css: { include: /tokens\.css/ },
  },
});
