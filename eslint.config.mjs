// ESLint flat config. Lints the scanner (Node), the shared verdict
// module and the dashboard's inline scripts (browser, via
// eslint-plugin-html), and the tests.
import js from "@eslint/js";
import globals from "globals";
import html from "eslint-plugin-html";

const rules = {
  "no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
  "no-empty": ["error", { allowEmptyCatch: true }],
  eqeqeq: ["error", "always", { null: "ignore" }],
  "no-implicit-globals": "error",
  "no-var": "error",
  "prefer-const": ["error", { destructuring: "all" }],
};

export default [
  { ignores: ["node_modules/", "public/api/", "data/", "public/data.json"] },
  js.configs.recommended,
  {
    files: ["src/**/*.mjs", "test/**/*.mjs", "eslint.config.mjs"],
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: { ...globals.node } },
    rules,
  },
  {
    // The smoke and live tests run code inside the page too.
    files: ["test/smoke.mjs", "test/live.mjs"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: ["public/**/*.mjs"],
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: { ...globals.browser } },
    rules,
  },
  {
    // Dashboard inline scripts: one classic script (shared top level
    // across blocks) and one module script.
    files: ["**/*.html"],
    plugins: { html },
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: { ...globals.browser } },
    rules: { ...rules, "no-implicit-globals": "off" },
  },
];
