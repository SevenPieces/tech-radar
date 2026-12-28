// tests/output-dir.test.mjs
// The digest directory is resolved once in code: the shared resolver, every default path
// under it, and the error each CLI reports when the directory cannot be resolved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveOutputDir } from '../scripts/lib/output-dir.mjs';
import { emptyState } from '../scripts/update-state.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const FIXTURE_CONFIG = fileURLToPath(new URL('./fixtures/digest/config', import.meta.url));
const GOOD_MD = fileURLToPath(new URL('./fixtures/digest/good.md', import.meta.url));
const GOOD_PLAN = fileURLToPath(new URL('./fixtures/digest/plan.json', import.meta.url));

function script(name) {
  return join(REPO, 'scripts', name);
}

function setupConfig(dir, { outputDir = './digest', removeOutputDir = false } = {}) {
  const cfg = join(dir, 'config');
  cpSync(FIXTURE_CONFIG, cfg, { recursive: true });
  const settingsPath = join(cfg, 'settings.md');
  const lines = readFileSync(settingsPath, 'utf8')
    .split('\n')
    .filter((line) => !/^\|\s*output_dir\s*\|/.test(line));
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  if (!removeOutputDir) lines.push(`| output_dir | ${outputDir} | test |`);
  for (const [key, value] of [['watchlist_retention_weeks', 4], ['runs_history_max', 52]]) {
    if (!lines.some((line) => new RegExp(`^\\|\\s*${key}\\s*\\|`).test(line))) {
      lines.push(`| ${key} | ${value} | test |`);
    }
  }
  writeFileSync(settingsPath, lines.join('\n') + '\n');
  return cfg;
}

function runCli(name, args, cwd) {
  return spawnSync(process.execPath, [script(name), ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, TECH_RADAR_DIR: '' },
  });
}

test('resolveOutputDir resolves the environment override or output_dir literally against the cwd', () => {
  assert.equal(resolveOutputDir({ output_dir: './tech-radar' }, {}, '/work'), '/work/tech-radar');
  assert.equal(resolveOutputDir({ output_dir: 'from-settings' }, { TECH_RADAR_DIR: 'from-env' }, '/work'), '/work/from-env');
  assert.equal(resolveOutputDir({ output_dir: 'from-settings' }, { TECH_RADAR_DIR: '  ' }, '/work'), '/work/from-settings');
  assert.equal(resolveOutputDir({ output_dir: '.' }, {}, '/work/tech-radar'), '/work/tech-radar');
  assert.equal(
    resolveOutputDir({ output_dir: './tech-radar' }, {}, '/work/tech-radar'),
    '/work/tech-radar/tech-radar',
    'literal resolution nests when the cwd is already named tech-radar',
  );
  assert.throws(
    () => resolveOutputDir({ output_dir: '' }, {}, '/work'),
    /output_dir is missing or invalid in config\/settings\.md/,
  );
});

test('update-state plan reads the state and prints outputDir under the resolved directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tech-radar-dir-plan-'));
  try {
    const cfg = setupConfig(dir, { outputDir: './digest' });
    const state = emptyState(['ai-llm', 'quantum']);
    const covered = new Date(Date.now() - 2 * 864e5).toISOString();
    state.domains['ai-llm'].lastCoveredAt = covered;
    mkdirSync(join(dir, 'digest'), { recursive: true });
    writeFileSync(join(dir, 'digest', 'tech-radar-state.json'), JSON.stringify(state));
    const res = runCli('update-state.mjs', ['plan', '--config', cfg], dir);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const plan = JSON.parse(res.stdout);
    assert.equal(plan.outputDir, resolve(dir, 'digest'));
    assert.equal(plan.perDomain['ai-llm'].since, covered, 'the default --state came from the resolved directory');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('update-state update without --state merges into the state under the resolved directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tech-radar-dir-update-'));
  try {
    const cfg = setupConfig(dir, { outputDir: './digest' });
    const statePath = join(dir, 'digest', 'tech-radar-state.json');
    mkdirSync(join(dir, 'digest'), { recursive: true });
    const firstItems = join(dir, 'first.json');
    const secondItems = join(dir, 'second.json');
    writeFileSync(firstItems, JSON.stringify([{
      title: 'First story', domain: 'ai-llm', outlet: 'Hugging Face blog',
      primaryUrl: 'https://huggingface.co/blog/first', flags: ['new'],
    }]));
    writeFileSync(secondItems, JSON.stringify([{
      title: 'Second story', domain: 'ai-llm', outlet: 'Hugging Face blog',
      primaryUrl: 'https://huggingface.co/blog/second', flags: ['new'],
    }]));
    const first = runCli('update-state.mjs', ['update', '--state', statePath, '--items', firstItems,
      '--out', statePath, '--date', '2026-09-23', '--config', cfg], dir);
    assert.equal(first.status, 0, first.stderr + first.stdout);
    const second = runCli('update-state.mjs', ['update', '--items', secondItems,
      '--out', statePath, '--date', '2026-09-24', '--config', cfg], dir);
    assert.equal(second.status, 0, second.stderr + second.stdout);
    assert.equal(Object.keys(JSON.parse(readFileSync(statePath, 'utf8')).items).length, 2,
      'the second update read and preserved the state in the resolved directory');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('render-html without --out writes the rendered digest under the resolved directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tech-radar-dir-render-'));
  try {
    const cfg = setupConfig(dir, { outputDir: './digest' });
    mkdirSync(join(dir, 'digest'), { recursive: true });
    const res = runCli('render-html.mjs', [GOOD_MD, '--config', cfg], dir);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const out = join(dir, 'digest', 'good.html');
    assert.equal(existsSync(out), true, 'the default output is <output_dir>/<input basename>.html');
    assert.match(readFileSync(out, 'utf8'), /<html/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check-quality without --plan reads .plan.json under the resolved directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tech-radar-dir-gate-'));
  try {
    const cfg = setupConfig(dir, { outputDir: './digest' });
    mkdirSync(join(dir, 'digest'), { recursive: true });
    writeFileSync(join(dir, 'digest', '.plan.json'), readFileSync(GOOD_PLAN, 'utf8'));
    const res = runCli('check-quality.mjs', [GOOD_MD, '--config', cfg], dir);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.match(res.stdout, /QUALITY: PASS/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('each CLI names a missing output_dir when it must resolve a default path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tech-radar-dir-missing-'));
  try {
    const cfg = setupConfig(dir, { removeOutputDir: true });
    const cases = [
      ['update-state.mjs', ['plan', '--config', cfg]],
      ['render-html.mjs', [GOOD_MD, '--config', cfg]],
      ['check-quality.mjs', [GOOD_MD, '--config', cfg]],
    ];
    for (const [name, args] of cases) {
      const res = runCli(name, args, dir);
      assert.equal(res.status, 2, name + ': ' + res.stderr + res.stdout);
      assert.match(res.stderr + res.stdout, /output_dir/, name + ' names the missing setting');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
