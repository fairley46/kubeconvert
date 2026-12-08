import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const packageZones = [
  ["@kubeconvert/engine", "packages/engine"],
  ["@kubeconvert/cli", "apps/cli"],
  ["@kubeconvert/mcp", "apps/mcp"],
  ["@kubeconvert/bin", "apps/bin"],
];

/**
 * @param {string} file
 * @returns {"engine" | "cli" | "mcp" | "bin" | null}
 */
function zoneOf(file) {
  const rel = path
    .relative(repoRoot, path.resolve(file))
    .split(path.sep)
    .join("/");
  if (rel === "packages/engine" || rel.startsWith("packages/engine/"))
    return "engine";
  if (rel === "apps/cli" || rel.startsWith("apps/cli/")) return "cli";
  if (rel === "apps/mcp" || rel.startsWith("apps/mcp/")) return "mcp";
  if (rel === "apps/bin" || rel.startsWith("apps/bin/")) return "bin";
  return null;
}

/**
 * @param {string} fromFile
 * @param {string} source
 * @returns {string | null}
 */
function resolveSpecifier(fromFile, source) {
  if (source.startsWith(".")) {
    return path.resolve(path.dirname(fromFile), source);
  }
  for (const [name, dir] of packageZones) {
    if (source === name) return path.join(repoRoot, dir);
    if (source.startsWith(`${name}/`)) {
      return path.join(repoRoot, dir, source.slice(name.length + 1));
    }
  }
  return null;
}

/**
 * @param {"engine" | "cli" | "mcp" | "bin"} fromZone
 * @param {"engine" | "cli" | "mcp" | "bin"} toZone
 * @param {string} source
 * @returns {string | null}
 */
function boundaryMessage(fromZone, toZone, source) {
  if (fromZone === "engine" && toZone !== "engine") {
    return `Move shared code into packages/engine. packages/engine must not import \`${source}\` from apps. Keep app-only code in apps, and pass data into the engine from the caller.`;
  }
  if (fromZone === "cli" && toZone === "mcp") {
    return `apps/cli must not import \`${source}\` from apps/mcp. Use @kubeconvert/engine for shared code. apps/bin is the app that may import both apps.`;
  }
  if (fromZone === "mcp" && toZone === "cli") {
    return `apps/mcp must not import \`${source}\` from apps/cli. Use @kubeconvert/engine for shared code. apps/bin is the app that may import both apps.`;
  }
  return null;
}

/**
 * @param {import("eslint").Rule.Node} node
 * @returns {string | null}
 */
function literalSource(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string")
    return node.value;
  return null;
}

/** @type {import("eslint").Rule.RuleModule} */
const importBoundaries = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep the engine independent of apps, and keep the CLI and MCP apps from importing each other.",
    },
    schema: [],
    messages: {
      boundary: "{{message}}",
    },
  },
  create(context) {
    const filename = context.filename;
    if (!filename || filename === "<input>" || filename === "<text>") return {};
    const fromZone = zoneOf(filename);
    if (!fromZone) return {};

    /**
     * @param {import("eslint").Rule.Node | null | undefined} sourceNode
     */
    function check(sourceNode) {
      const source = literalSource(sourceNode);
      if (!source || !sourceNode) return;
      const resolved = resolveSpecifier(filename, source);
      if (!resolved) return;
      const toZone = zoneOf(resolved);
      if (!toZone) return;
      const message = boundaryMessage(fromZone, toZone, source);
      if (!message) return;
      context.report({
        node: sourceNode,
        messageId: "boundary",
        data: { message },
      });
    }

    return {
      ImportDeclaration(node) {
        check(node.source);
      },
      ImportExpression(node) {
        check(node.source);
      },
      ExportAllDeclaration(node) {
        check(node.source);
      },
      ExportNamedDeclaration(node) {
        check(node.source);
      },
      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "require"
        ) {
          check(node.arguments[0]);
        }
      },
    };
  },
};

export default importBoundaries;
