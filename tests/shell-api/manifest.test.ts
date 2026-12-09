import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// The shell API is odd-worktree's own code: there is no nested package manifest any more (T5), so
// what is left to hold here is the ONE manifest Pi reads — this package's root `package.json`.
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const manifest = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));

test("keywords contains pi-package", () => {
  assert.ok(Array.isArray(manifest.keywords), "keywords must be an array");
  assert.ok(
    manifest.keywords.includes("pi-package"),
    `keywords must contain "pi-package", got ${JSON.stringify(manifest.keywords)}`,
  );
});

test("pi.extensions is a non-empty array of package-root-relative paths", () => {
  const extensions = manifest.pi?.extensions;
  assert.ok(Array.isArray(extensions), "pi.extensions must be an array");
  assert.ok(extensions.length > 0, "pi.extensions must not be empty");
  for (const entry of extensions) {
    assert.equal(typeof entry, "string", `pi.extensions entry must be a string: ${entry}`);
    assert.ok(entry.length > 0, "pi.extensions entry must not be empty");
    assert.ok(!isAbsolute(entry), `pi.extensions entry must be package-root relative: ${entry}`);
  }
});

// A `*.<ext>` pattern is how this package names its compiled entries: Pi expands the pattern
// (docs/packages.md: "Arrays accept glob patterns and exclusions"). `dist/` is build output and a
// checkout does not hold it, so here a pattern is checked as a declaration — inside the package,
// ending in a loadable extension. That the files it names exist in what ships is the packed
// artifact's own test, run against the tarball.
test("every declared extension path stays inside the package, and a pattern ends in a loadable extension", () => {
  for (const entry of manifest.pi.extensions) {
    const star = entry.indexOf("*");
    const relativeToRoot = relative(packageRoot, resolve(packageRoot, star < 0 ? entry : dirname(entry)));
    assert.ok(
      !relativeToRoot.startsWith("..") && !isAbsolute(entry),
      `extension path escapes the package root: ${entry}`,
    );
    if (star >= 0) {
      assert.match(
        entry.slice(star + 1),
        /^\.[cm]?js$/,
        `extension pattern must name a .js, .cjs or .mjs file: ${entry}`,
      );
      continue;
    }
    assert.ok(existsSync(resolve(packageRoot, entry)), `extension path does not exist: ${entry}`);
    const resolved = resolve(packageRoot, entry);
    const stat = statSync(resolved);
    assert.ok(
      stat.isFile() || stat.isDirectory(),
      `extension path is neither a file nor a directory: ${entry}`,
    );
    if (stat.isDirectory()) {
      // Pi discovers a directory's entries itself: a top-level `.ts`/`.js` file, or a
      // subdirectory's `index.ts`/`index.js`. A directory that offers none loads nothing.
      const discoverable = readdirSync(resolved, { withFileTypes: true }).filter((child) =>
        child.isFile()
          ? /\.(ts|js)$/.test(child.name)
          : child.isDirectory() &&
            (existsSync(resolve(resolved, child.name, "index.ts")) ||
              existsSync(resolve(resolved, child.name, "index.js"))),
      );
      assert.ok(discoverable.length > 0, `extension directory offers no entry: ${entry}`);
    }
  }
});
