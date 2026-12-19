import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
  globalIgnores([
    "dist",
    "dist-*",
    // Session worktrees and Antigravity workspace hooks/rules: not app code.
    ".claude",
    ".agents",
    // Generated at dev/build start by the esbuild plugins in vite.config.ts.
    "public/riptide-sw-router.js",
    "public/sapphire-sw-router.js",
    // The games library (scripts/fruit-sync.sh), not ours.
    "vendor",
    // /design-sync: its kit and preview cards, the staged converter and the
    // bundle it builds. None of it is app code.
    ".design-sync",
    ".ds-sync",
    "ds-bundle",
  ]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parser: tseslint.parser,
      parserOptions: {
        project: false, 
        tsconfigRootDir: process.cwd(), 
      },
    },
  },
]);
