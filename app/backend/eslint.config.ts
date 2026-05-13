/**
 * Backend ESLint config. Strict-typescript-eslint with project-aware rules so
 * the type checker's findings show up in lint output too. Test files relax a
 * few rules (allow non-null assertions in arrange/act blocks).
 */
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // ESLint config + Drizzle config files are read by tooling but not part of
    // the runtime project; they aren't in tsconfig.json's include list, so the
    // type-aware lint rules can't parse them. Skip them at the lint level.
    ignores: [
      "node_modules/**",
      "bundle/**",
      "sidecar-bin/**",
      "drizzle/**",
      "eslint.config.ts",
      "drizzle.*.config.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": [
        "warn",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      // We do a lot of dialect-bridging via `as unknown as T` — the alternative
      // is dialect-specific call sites everywhere. Keep the rule off rather
      // than scattering // eslint-disable lines.
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    files: ["src/__tests__/**/*.ts"],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  }
);
