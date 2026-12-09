#!/usr/bin/env node
// Compiles the package's TypeScript sources into `dist/` for the published tarball.
//
// Node refuses to strip types for ANY file under a `node_modules` directory, and Pi installs this
// package under one (`~/.pi/agent/npm/node_modules/pi-odd-worktree/`), so a tarball that ships
// `extensions/settings.ts` fails before the entry runs. The repository stays TypeScript; what ships
// is this build's output.
//
// `dist/` mirrors the source tree, so `lib/extension-support/lib-seam.ts` resolves `lib/` from its
// own URL and finds the emitted file beside it: the seam reaches a lib module by a bare
// `"<name>.js"` and only considers `.ts` and `.js` files, so `dist/lib/**/*.js` is what satisfies it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The two trees the tarball's `pi.extensions` and `libRequire` reach. Everything else ships as written.
const SOURCES = ["lib", "extensions"];
const DIST = "dist";

// The emitted format decides the extension: the package has no `"type"` field, so a `.js` file is
// CommonJS and only `.mjs` is ESM.
const ESM_EXTENSION = ".mjs";
const CJS_EXTENSION = ".js";

const COMPILER_OPTIONS = {
  target: ts.ScriptTarget.ES2022,
  // The module syntax stays as written: an ESM file keeps its `import`/`export`, a CommonJS file
  // keeps `require`/`module.exports`. `Preserve` is what makes this literal — `ESNext` inserts an
  // `export {}` to mark a module that only had type imports, which would turn CommonJS into ESM.
  module: ts.ModuleKind.Preserve,
  sourceMap: false,
  inlineSourceMap: false,
};

// Every relative specifier form a module reaches another one with: `require("x.ts")`,
// `from "x.ts"` (import and export alike), `import("x.ts")` and a bare `import "x.ts"`.
const SPECIFIER_PREFIX = String.raw`\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s+`;
const RELATIVE_TS_SPECIFIER = new RegExp(`(${SPECIFIER_PREFIX})(["'])(\\.{1,2}/[^"'\\n]*?\\.ts)\\2`, "g");
const TS_SPECIFIER = new RegExp(`(?:${SPECIFIER_PREFIX})(["'])([^"'\\n]*\\.ts)\\1`, "g");

const failures = [];

function relative(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function transpile(file, text) {
  const result = ts.transpileModule(text, {
    fileName: file,
    compilerOptions: COMPILER_OPTIONS,
    reportDiagnostics: true,
  });
  for (const diagnostic of result.diagnostics ?? []) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error) continue;
    failures.push(`${relative(file)}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`);
  }
  return result.outputText;
}

// The format is read from the transpiled code, never from the TypeScript text: `import type` is
// erased, so a CommonJS module whose only module syntax was a type-only import stays CommonJS.
function formatOf(file, code) {
  return ts.isExternalModule(ts.createSourceFile(file, code, ts.ScriptTarget.ESNext, false)) ? "ESM" : "CJS";
}

// A specifier names a SOURCE file; the emitted file for that source is the one the host must load.
function rewriteSpecifiers(code, file, emitted) {
  return code.replace(RELATIVE_TS_SPECIFIER, (match, prefix, quote, specifier) => {
    const target = path.resolve(path.dirname(file), specifier);
    const targetPlan = emitted.get(target);
    if (targetPlan === undefined) {
      failures.push(`${relative(file)}: ${quote}${specifier}${quote} names ${relative(target)}, which this build has no emitted file for`);
      return match;
    }
    return `${prefix}${quote}${specifier.replace(/\.ts$/, targetPlan.extension)}${quote}`;
  });
}

function build() {
  // Nothing may survive from an earlier build: a file whose source was renamed would otherwise ship
  // with no source behind it, and `npm pack` would carry it.
  fs.rmSync(path.join(ROOT, DIST), { recursive: true, force: true });

  const files = SOURCES.flatMap((dir) => walk(path.join(ROOT, dir)))
    .filter((file) => file.endsWith(".ts"))
    // A declaration file states types only: it has no runtime code, so there is nothing to emit and
    // no import can name it at run time (a type-only import is erased).
    .filter((file) => !file.endsWith(".d.ts"));

  // Every file is transpiled before anything is written: a specifier's emitted extension is its
  // target's format, which is only known once that target's own types are erased.
  const emitted = new Map();
  for (const file of files) {
    const code = transpile(file, fs.readFileSync(file, "utf8"));
    const format = formatOf(file, code);
    const extension = format === "ESM" ? ESM_EXTENSION : CJS_EXTENSION;
    const out = path.posix.join(DIST, relative(file)).replace(/\.ts$/, extension);
    emitted.set(file, { file, code, format, extension, out });
  }

  const counts = { CJS: 0, ESM: 0 };
  for (const source of emitted.values()) {
    const code = rewriteSpecifiers(source.code, source.file, emitted);
    // The host loads the emitted file, so a `.ts` specifier that survived the rewrite is a broken
    // import at run time, never a repository path a reader might want.
    for (const leftover of code.matchAll(TS_SPECIFIER)) {
      failures.push(`${source.out}: the output still names ${leftover[2]}, which the published package does not ship`);
    }
    const target = path.join(ROOT, source.out);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, code);
    counts[source.format] += 1;
  }

  if (failures.length > 0) {
    for (const failure of failures) console.error(`build-package: ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log(`${counts.CJS + counts.ESM} files: CJS ${counts.CJS}, ESM ${counts.ESM}`);
}

build();
