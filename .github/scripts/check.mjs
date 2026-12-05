// Checks the marketplace and its plugins; no dependencies. Run from the repo root:
//   node .github/scripts/check.mjs [--offline]      (--offline skips the npm check)
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const OFFLINE = process.argv.includes("--offline");
const errors = [];
const fail = (msg) => errors.push(msg);

function readJson(rel) {
  try {
    return JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
  } catch (e) {
    fail(`${rel}: ${e.message}`);
    return null;
  }
}

const semver = /^\d+\.\d+\.\d+$/;
const cmp = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

// 1. JSON files parse
const market = readJson(".claude-plugin/marketplace.json");
const plugins = readdirSync(ROOT).filter((d) => existsSync(join(ROOT, d, ".claude-plugin", "plugin.json")));
const manifests = {};
for (const d of plugins) {
  manifests[d] = readJson(`${d}/.claude-plugin/plugin.json`);
  if (existsSync(join(ROOT, d, ".mcp.json"))) readJson(`${d}/.mcp.json`);
}

// 2. SKILL.md frontmatter: name and description, written so YAML reads them as plain strings
for (const d of plugins) {
  const skills = join(ROOT, d, "skills");
  if (!existsSync(skills)) continue;
  for (const s of readdirSync(skills)) {
    const rel = `${d}/skills/${s}/SKILL.md`;
    if (!existsSync(join(ROOT, rel))) { fail(`${d}/skills/${s}: no SKILL.md`); continue; }
    const m = readFileSync(join(ROOT, rel), "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
    if (!m) { fail(`${rel}: no frontmatter`); continue; }
    const fields = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([\w-]+):\s*(.*)$/);
      if (!kv) { fail(`${rel}: cannot read the line "${line}"`); continue; }
      let [, key, value] = kv;
      const q = value[0];
      if (q === '"' || q === "'") {
        if (value.length < 2 || !value.endsWith(q)) fail(`${rel}: ${key} has an unclosed quote`);
        value = value.slice(1, -1);
      } else if (/: |\s#/.test(value) || /^[\[{>|&*!%@`]/.test(value)) {
        fail(`${rel}: ${key} must be quoted (it has a colon, a # or starts with a special character)`);
      }
      fields[key] = value;
    }
    if (!fields.name) fail(`${rel}: no name`);
    else if (fields.name !== s) fail(`${rel}: name "${fields.name}" is not the folder name "${s}"`);
    if (!fields.description) fail(`${rel}: no description`);
  }
}

// 3. marketplace and plugin folders agree
const mv = market?.metadata?.version;
if (market) {
  if (!semver.test(mv || "")) fail(`marketplace.json: metadata.version "${mv}" is not x.y.z`);
  const listed = (market.plugins || []).map((p) => p.name);
  for (const p of market.plugins || []) {
    const dir = (p.source || "").replace(/^\.\//, "");
    const man = manifests[dir];
    if (!man) { fail(`marketplace.json: ${p.name} has no plugin at ${p.source}`); continue; }
    if (man.name !== p.name) fail(`marketplace.json: ${p.name} is "${man.name}" in ${dir}/.claude-plugin/plugin.json`);
  }
  for (const d of plugins) if (!listed.includes(manifests[d]?.name)) fail(`${d}: not listed in marketplace.json`);
}
for (const d of plugins) {
  const v = manifests[d]?.version;
  if (!semver.test(v || "")) fail(`${d}/.claude-plugin/plugin.json: version "${v}" is not x.y.z`);
  else if (semver.test(mv || "") && cmp(v, mv) > 0) fail(`${d}: version ${v} is above the marketplace version ${mv}`);
}

// 4. every server runs one exact npm version of the plugin's own package
const pins = [];
for (const d of plugins) {
  const rel = `${d}/.mcp.json`;
  if (!existsSync(join(ROOT, rel))) { fail(`${d}: no .mcp.json`); continue; }
  const servers = readJson(rel)?.mcpServers || {};
  for (const [name, srv] of Object.entries(servers)) {
    const arg = (srv.args || []).find((a) => /^[a-z0-9@][^\s]*@[^\s@]+$/.test(a) && !a.startsWith("-"));
    if (srv.command !== "npx" || !arg) { fail(`${rel}: ${name} does not run "npx -y <package>@<version>"`); continue; }
    const at = arg.lastIndexOf("@");
    const pkg = arg.slice(0, at), ver = arg.slice(at + 1);
    if (!semver.test(ver)) fail(`${rel}: ${arg} is not an exact x.y.z version`);
    if (pkg !== d) fail(`${rel}: runs ${pkg}, the plugin folder is ${d}`);
    if (!(srv.args || []).includes("-y")) fail(`${rel}: ${name} needs -y so npx does not ask`);
    if (semver.test(ver)) pins.push({ rel, pkg, ver });
  }
}

// 5. each pinned version is on npm
if (!OFFLINE) {
  for (const { rel, pkg, ver } of pins) {
    let status = 0;
    for (let i = 0; i < 3 && status !== 200 && status !== 404; i++) {
      try {
        status = (await fetch(`https://registry.npmjs.org/${pkg}/${ver}`)).status;
      } catch {
        status = 0;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    if (status === 404) fail(`${rel}: ${pkg}@${ver} is not on npm yet, publish it first`);
    else if (status !== 200) fail(`${rel}: could not check ${pkg}@${ver} on npm (status ${status})`);
    else console.log(`ok  ${pkg}@${ver} is on npm`);
  }
}

if (errors.length) {
  console.error(`\n${errors.length} problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`ok  ${plugins.length} plugins, marketplace ${mv}`);
