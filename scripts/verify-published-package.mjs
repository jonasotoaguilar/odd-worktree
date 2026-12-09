// Checks the package the registry serves, from its installed `node_modules` position: Node refuses
// to strip types there, so an entry shipped as TypeScript loads nowhere while the repository's own
// suite stays green. That failure reached a published version once; this is the check that sees it.
import * as fs from "node:fs";
import * as path from "node:path";

const pkgDir = path.resolve(process.argv[2] ?? ".");
const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));

function fail(message) {
  console.error(`verify-published-package: ${message}`);
  process.exit(1);
}

const entries = [];
for (const pattern of pkg.pi?.extensions ?? []) {
  const star = pattern.indexOf("*");
  if (star < 0) {
    entries.push(path.resolve(pkgDir, pattern));
    continue;
  }
  const dir = path.resolve(pkgDir, path.dirname(pattern));
  const suffix = pattern.slice(star + 1);
  if (!fs.existsSync(dir)) fail(`${pattern} names a directory that does not ship: ${dir}`);
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith(suffix)) entries.push(path.join(dir, name));
  }
}

const shipped = [];
const walk = (dir) => {
  for (const child of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, child.name);
    if (child.isDirectory()) walk(file);
    else shipped.push(file);
  }
};
const dist = path.join(pkgDir, "dist");
if (!fs.existsSync(dist)) fail(`the package ships no dist/: ${dist}`);
walk(dist);

const typescript = shipped.filter((file) => file.endsWith(".ts"));
console.log(`${entries.length} entries declared, ${shipped.length} files under dist, ${typescript.length} TypeScript files`);

if (entries.length === 0) fail("pi.extensions names no entry, so the installed package registers nothing");
if (typescript.length > 0) fail(`dist ships TypeScript, which Node cannot load under node_modules: ${path.relative(pkgDir, typescript[0])}`);
for (const entry of entries) {
  if (!fs.existsSync(entry)) fail(`pi.extensions names ${path.relative(pkgDir, entry)}, which does not ship`);
}
if (/\/(lib|extensions)\//.test(shipped.join("\n")) && pkg.files?.some((glob) => glob === "lib" || glob === "extensions")) {
  fail("the package ships its TypeScript sources as well as the build, so a stale copy could load instead");
}
