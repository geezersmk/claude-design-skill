#!/usr/bin/env node
// Repository validation checks for the interface-design plugin.
//
// This repo ships as content (markdown skills/commands + JSON manifests), so
// the meaningful "tests" are integrity checks on that content: valid JSON,
// in-sync versions, intact internal references, and well-formed frontmatter.
//
// Zero dependencies — runs on any Node 18+ with `node scripts/validate.mjs`.

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;

function check(name, fn) {
  checks++;
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}`);
    console.log(`       ${err.message}`);
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function readJSON(rel) {
  try {
    return JSON.parse(read(rel));
  } catch (err) {
    throw new Error(`${rel} is not valid JSON: ${err.message}`);
  }
}

// Parse a leading `---` YAML-ish frontmatter block. Only handles the flat
// `key: value` shape these files use — enough to assert required keys exist.
function parseFrontmatter(content, rel) {
  assert(content.startsWith('---\n'), `${rel} is missing opening frontmatter delimiter`);
  const end = content.indexOf('\n---', 4);
  assert(end !== -1, `${rel} is missing closing frontmatter delimiter`);
  const body = content.slice(4, end);
  const fields = {};
  for (const line of body.split('\n')) {
    if (!line.trim()) continue;
    const idx = line.indexOf(':');
    assert(idx !== -1, `${rel} has malformed frontmatter line: "${line}"`);
    fields[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return fields;
}

const JSON_MANIFESTS = ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json'];

console.log('JSON manifests parse and have required keys');
check('plugin.json has name + version', () => {
  const p = readJSON('.claude-plugin/plugin.json');
  for (const key of ['name', 'version', 'commands', 'skills']) {
    assert(p[key], `plugin.json missing "${key}"`);
  }
});
check('marketplace.json has a plugin entry with name + version', () => {
  const m = readJSON('.claude-plugin/marketplace.json');
  assert(Array.isArray(m.plugins) && m.plugins.length > 0, 'marketplace.json has no plugins');
  for (const key of ['name', 'version', 'source']) {
    assert(m.plugins[0][key], `marketplace.json plugins[0] missing "${key}"`);
  }
});

console.log('Version is in sync across manifests');
check('plugin.json version === marketplace.json plugins[0].version', () => {
  const a = readJSON('.claude-plugin/plugin.json').version;
  const b = readJSON('.claude-plugin/marketplace.json').plugins[0].version;
  assert(a === b, `version mismatch: plugin.json="${a}" vs marketplace.json="${b}"`);
});

console.log('Version follows the YYYY.M.D.HHMM scheme the hook produces');
check('plugin.json version matches timestamp format', () => {
  const v = readJSON('.claude-plugin/plugin.json').version;
  assert(
    /^\d{4}\.\d{1,2}\.\d{1,2}\.\d{4}$/.test(v),
    `version "${v}" does not match YYYY.M.D.HHMM`
  );
});

console.log('Command + skill files have valid frontmatter');
const COMMANDS_DIR = '.claude/commands';
for (const file of readdirSync(join(ROOT, COMMANDS_DIR)).filter((f) => f.endsWith('.md'))) {
  const rel = `${COMMANDS_DIR}/${file}`;
  check(`${rel} frontmatter`, () => {
    const fm = parseFrontmatter(read(rel), rel);
    assert(fm.name, `${rel} frontmatter missing "name"`);
    assert(fm.description, `${rel} frontmatter missing "description"`);
    const expected = `interface-design:${basename(file, '.md')}`;
    assert(
      fm.name === expected,
      `${rel} name "${fm.name}" should be "${expected}" (match filename + convention)`
    );
  });
}
check('SKILL.md frontmatter', () => {
  const rel = '.claude/skills/interface-design/SKILL.md';
  const fm = parseFrontmatter(read(rel), rel);
  assert(fm.name === 'interface-design', `SKILL.md name should be "interface-design", got "${fm.name}"`);
  assert(fm.description, 'SKILL.md frontmatter missing "description"');
});

console.log('Internal reference paths resolve');
// Structural references are written as inline-code relative paths. Check the
// repo-internal ones (references/* and ../skills/*); skip runtime user paths
// like `.interface-design/system.md` which live in the consumer's project.
const REF_RE = /`((?:\.\.\/skills\/|references\/)[^`]+\.(?:md|yaml))`/g;
const mdFiles = [];
(function walk(dir) {
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(rel);
    else if (entry.name.endsWith('.md')) mdFiles.push(rel);
  }
})('.claude');

for (const rel of mdFiles) {
  const content = read(rel);
  const refs = [...content.matchAll(REF_RE)].map((m) => m[1]);
  if (refs.length === 0) continue;
  check(`${rel} references resolve`, () => {
    for (const ref of refs) {
      const target = resolve(ROOT, dirname(rel), ref);
      assert(existsSync(target), `broken reference "${ref}" (resolved: ${target.replace(ROOT, '.')})`);
    }
  });
}

console.log('Pre-commit hook is portable across GNU and BSD sed');
check('.githooks/pre-commit guards sed portability', () => {
  const hook = read('.githooks/pre-commit');
  // It's fine to reference `sed -i ''` inside a BSD branch, but the manifest
  // edits must not call it unconditionally, and a GNU/BSD detection must exist.
  assert(
    /sed\s+--version/.test(hook),
    'hook should detect GNU vs BSD sed (e.g. `sed --version`) before editing in place'
  );
  const editsManifestWithBsdSed = /sed\s+-i\s+''\s+"[^"]*"\s+\.claude-plugin/.test(hook);
  assert(
    !editsManifestWithBsdSed,
    "hook edits a manifest with unconditional BSD-only `sed -i ''`; route through the portable wrapper"
  );
});

console.log('');
if (failures > 0) {
  console.log(`✗ ${failures} of ${checks} checks failed`);
  process.exit(1);
} else {
  console.log(`✓ all ${checks} checks passed`);
}
