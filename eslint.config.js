import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "src-tauri", "src/bindings.ts", "experiments", ".claude"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: { ecmaVersion: 2022, globals: globals.browser },
    plugins: { "react-hooks": reactHooks, "react-refresh": reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
    },
  },
  {
    // The checks say what they look for by its finder, so that changed markup is adapted in one place (research/ui-driving.md).
    files: ["scripts/ui-check*.ts", "scripts/ui-frame/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "Literal[value=/^\\(?\\/\\/[*a-z]/]",
          "TemplateElement[value.raw=/(^\\(?\\/\\/[*a-z])|\\[(@|contains\\(|normalize-space\\()/]",
          "Literal[value=/querySelector/]",
          "TemplateElement[value.raw=/querySelector/]",
        ].map((selector) => ({ selector, message: "A UI check has no selector of its own: add a finder to scripts/ui-finders.ts." })),
      ],
    },
  },
);
