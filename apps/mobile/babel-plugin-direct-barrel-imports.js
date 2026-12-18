// `@t3tools/contracts` is a barrel of 84 `export * from` files that each build Effect
// schemas at module load. Any import from it ran all of them (~1 s on a low-end phone). This
// plugin points each named import at the file that defines the name, so with inline requires
// only the files a code path uses are loaded. Names it cannot place keep the barrel import.
const fs = require("node:fs");
const path = require("node:path");
const parser = require(
  require.resolve("@babel/parser", { paths: [path.dirname(require.resolve("@babel/core"))] }),
);

const PACKAGES_ROOT = path.resolve(__dirname, "../../packages");
const barrelFiles = new Map();

// The entry file of a `@t3tools/<pkg>[/subpath]` import when that file re-exports with
// `export * from`; otherwise null.
function barrelFileFor(source) {
  if (barrelFiles.has(source)) return barrelFiles.get(source);
  let result = null;
  const match = /^@t3tools\/([^/]+)(\/.*)?$/.exec(source);
  if (match) {
    try {
      const pkgDir = path.join(PACKAGES_ROOT, match[1]);
      const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
      let entry = pkg.exports?.[match[2] ? `.${match[2]}` : "."];
      if (entry && typeof entry === "object") entry = entry.import ?? entry.default;
      if (typeof entry === "string") {
        const file = path.join(pkgDir, entry);
        if (fs.existsSync(file) && /^export \* from /m.test(fs.readFileSync(file, "utf8"))) {
          result = file;
        }
      }
    } catch {
      result = null;
    }
  }
  barrelFiles.set(source, result);
  return result;
}

const exportMaps = new Map();

function parseFile(file) {
  return parser.parse(fs.readFileSync(file, "utf8"), {
    sourceType: "module",
    plugins: ["typescript", "jsx", "decorators-legacy", "importAttributes"],
  });
}

function resolveRelative(from, spec) {
  const base = path.resolve(path.dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

// name -> { file, imported } where `imported` is the name inside `file`.
function collectExports(file, seen = new Set()) {
  const out = new Map();
  if (seen.has(file)) return out;
  seen.add(file);
  const ast = parseFile(file);
  for (const node of ast.program.body) {
    if (node.type === "ExportAllDeclaration" && !node.exported) {
      const target = resolveRelative(file, node.source.value);
      if (!target) continue;
      for (const [name, where] of collectExports(target, seen)) {
        if (!out.has(name)) out.set(name, where);
      }
    } else if (node.type === "ExportAllDeclaration" && node.exported) {
      out.set(node.exported.name, { file, imported: node.exported.name });
    } else if (node.type === "ExportNamedDeclaration") {
      const decl = node.declaration;
      if (decl) {
        if (decl.type === "VariableDeclaration") {
          for (const d of decl.declarations) {
            if (d.id.type === "Identifier") out.set(d.id.name, { file, imported: d.id.name });
          }
        } else if (decl.id && decl.id.name) {
          out.set(decl.id.name, { file, imported: decl.id.name });
        }
      }
      for (const spec of node.specifiers || []) {
        const exported = spec.exported.name ?? spec.exported.value;
        if (node.source) {
          const target = resolveRelative(file, node.source.value);
          if (target && spec.type === "ExportSpecifier") {
            const inner = collectExports(target, new Set());
            out.set(exported, inner.get(spec.local.name) ?? { file, imported: exported });
          } else {
            out.set(exported, { file, imported: exported });
          }
        } else {
          out.set(exported, { file, imported: exported });
        }
      }
    }
  }
  return out;
}

function exportMapFor(source) {
  if (!exportMaps.has(source)) exportMaps.set(source, collectExports(barrelFileFor(source)));
  return exportMaps.get(source);
}

module.exports = function directBarrelImports({ types: t }) {
  return {
    name: "t3-direct-barrel-imports",
    visitor: {
      ImportDeclaration(p, state) {
        const source = p.node.source.value;
        if (!barrelFileFor(source) || p.node.importKind === "type") return;
        const map = exportMapFor(source);
        const keep = [];
        const byFile = new Map();
        for (const spec of p.node.specifiers) {
          if (spec.type !== "ImportSpecifier") {
            keep.push(spec);
            continue;
          }
          const name = spec.imported.name ?? spec.imported.value;
          const where = map.get(name);
          if (!where || spec.importKind === "type") {
            keep.push(spec);
            continue;
          }
          if (!byFile.has(where.file)) byFile.set(where.file, []);
          byFile.get(where.file).push(
            t.importSpecifier(t.identifier(spec.local.name), t.identifier(where.imported)),
          );
        }
        if (byFile.size === 0) return;
        const fromDir = state.filename ? path.dirname(state.filename) : null;
        const replacements = [];
        if (keep.length > 0) {
          replacements.push(t.importDeclaration(keep, t.stringLiteral(source)));
        }
        for (const [file, specs] of byFile) {
          let specifier = file;
          if (fromDir) {
            const rel = path.relative(fromDir, file).split(path.sep).join("/");
            specifier = rel.startsWith(".") ? rel : `./${rel}`;
          }
          replacements.push(t.importDeclaration(specs, t.stringLiteral(specifier)));
        }
        p.replaceWithMultiple(replacements);
      },
    },
  };
};
