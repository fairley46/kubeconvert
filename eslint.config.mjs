import js from "@eslint/js";
import eslintComments from "@eslint-community/eslint-plugin-eslint-comments";
import globals from "globals";
import tseslint from "typescript-eslint";
import importBoundaries from "./eslint/import-boundaries.mjs";

const commentsPlugin = {
  meta: { name: "@eslint-community/eslint-plugin-eslint-comments" },
  rules: eslintComments.rules,
};

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "node_modules/**",
      "artifacts/**",
      "release/**",
      "coverage/**",
      "fixtures/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
    plugins: {
      "eslint-comments": commentsPlugin,
      kubeconvert: {
        meta: { name: "kubeconvert" },
        rules: {
          "import-boundaries": importBoundaries,
        },
      },
    },
    rules: {
      "no-console": "off",
      "eslint-comments/require-description": "error",
      "kubeconvert/import-boundaries": "error",
    },
  },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-expect-error": "allow-with-description",
          "ts-ignore": "allow-with-description",
          "ts-nocheck": "allow-with-description",
          "ts-check": "allow-with-description",
          minimumDescriptionLength: 10,
        },
      ],
    },
  },
  {
    files: ["**/*.{js,mjs,cjs}"],
    rules: {
      "no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
);
