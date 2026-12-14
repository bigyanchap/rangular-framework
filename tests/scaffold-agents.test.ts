import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { renderScaffoldAgentsMarkdown } from '../packages/compiler/src/catalog';
import { DIAGNOSTIC_CODES } from '../packages/compiler/src/diagnostics';
import { TAG_MAP } from '../packages/compiler/src/codegen/generate';

// The scaffold AGENTS.md (2.0.0 concision round): every app from
// `rangular init` carries one generated brief for a coding agent,
// under a hard 9,000 byte budget. The tag list and the code list
// are generated from TAG_MAP and DIAGNOSTIC_CODES at init time,
// never hand-kept, and these tests fail if either list drifts
// from the compiler or the file outgrows its budget.

const ROOT = path.join(__dirname, '..', '..');
const cliPath = path.join(ROOT, 'dist', 'packages', 'cli', 'src', 'cli.js');
const BUDGET_BYTES = 9000;

function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
  // RANGULAR_SKIP_ALIGN keeps init runs offline, the same switch
  // the scaffold tests in stage12.test.ts use.
  const run = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, RANGULAR_SKIP_ALIGN: '1' },
  });
  return { status: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
}

/** The codes listed in the generated file, in file order. */
function listedCodes(agents: string): string[] {
  return [...agents.matchAll(/^- ([A-Z][A-Z0-9_]+): /gm)].map((m) => m[1]);
}

test('scaffold AGENTS.md: generated file fits the budget and carries the loop', () => {
  const agents = renderScaffoldAgentsMarkdown();
  const bytes = Buffer.byteLength(agents, 'utf8');
  assert.ok(bytes < BUDGET_BYTES, `AGENTS.md is ${bytes} bytes, budget is under ${BUDGET_BYTES}`);
  // What Rangular is, and the loop: build, look on a phone, verify
  // before done, never hand-edit the generated root.
  assert.match(agents, /subset of Angular/);
  assert.match(agents, /Nothing fails silently/);
  assert.match(agents, /rangular build/);
  assert.match(agents, /on a phone/);
  assert.match(agents, /rangular verify` before calling work done/);
  assert.match(agents, /src\/AppRoot\.tsx` is generated/);
  assert.match(agents, /never edit it/i);
  // The subset rules that bite a vibe-coding agent.
  assert.match(agents, /No DOM/);
  assert.match(agents, /No separate CSS files: styles live inside @Component/);
  assert.match(agents, /Event bindings call methods, never assignments/);
  assert.match(agents, /Forms only in supported shapes/);
  assert.match(agents, /Routing only in its supported shape/);
  assert.match(agents, /iOS wheel picker on both platforms/);
  // Where to read more.
  assert.match(agents, /catalog\.md/);
  assert.match(agents, /GUARDRAILS_FOR_VIBECODING\.md/);
  assert.match(agents, /docs\/AI_GUIDE\.md/);
  // No em dash and no en dash, the repo-wide writing rule.
  assert.ok(!agents.includes('\u2014'), 'no em dash in the generated file');
  assert.ok(!agents.includes('\u2013'), 'no en dash in the generated file');
});

test('scaffold AGENTS.md: code list matches DIAGNOSTIC_CODES exactly', () => {
  const agents = renderScaffoldAgentsMarkdown();
  assert.deepEqual(listedCodes(agents), Object.keys(DIAGNOSTIC_CODES),
    'every diagnostic code listed once, in catalog order, none missing, none extra');
  // Decisive codes an agent must recognise on sight.
  for (const code of ['GEN_ROUTER_NO_OUTLET', 'TPL_HANDLER', 'GEN_TEXT_GRADIENT',
    'GEN_EVENT_ASSIGNMENT', 'GEN_DEEP_MUTATION', 'GEN_UNKNOWN_TAG']) {
    assert.ok(agents.includes(`- ${code}: `), `lists ${code} with its line`);
  }
  // Each code line is one short line, so the whole list stays
  // inside the budget as codes are added.
  for (const line of agents.split('\n')) {
    if (/^- [A-Z][A-Z0-9_]+: /.test(line)) {
      assert.ok(line.length <= 90, `code line stays short: ${line}`);
    }
  }
});

test('scaffold AGENTS.md: fixed tag list matches TAG_MAP exactly', () => {
  const agents = renderScaffoldAgentsMarkdown();
  const line = agents.split('\n').find((l) => l.startsWith('Fixed tags'));
  assert.ok(line, 'the fixed tag list is present');
  const listed = line.replace(/^Fixed tags \(\d+\): /, '').replace(/\.$/, '').split(' ');
  assert.deepEqual(listed, Object.keys(TAG_MAP),
    'every template tag listed once, in catalog order, none missing, none extra');
});

test('scaffold AGENTS.md: the lists come from the catalog data, not a copy', () => {
  // Feed the generator a catalog that shares nothing with the real
  // one: if the tag or code list were hand-kept in the generator,
  // the real names would still appear and this would fail.
  const agents = renderScaffoldAgentsMarkdown({
    tags: [{ tag: 'wibble', component: 'RgWibble', from: '@rangular-framework/ui' }],
    diagnostics: [{ code: 'GEN_WIBBLE', meaning: 'A wibble was written where no wibble belongs.' }],
  });
  assert.ok(agents.includes('Fixed tags (1): wibble.'), 'tag list follows the data');
  assert.deepEqual(listedCodes(agents), ['GEN_WIBBLE'], 'code list follows the data');
  assert.ok(agents.includes('All 1 codes'), 'the code count follows the data');
  assert.ok(!agents.includes('GEN_ROUTER_NO_OUTLET'), 'no real code leaks into a fake catalog');
});

test('scaffold AGENTS.md: init --app writes the generated file into the app', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rangular-agents-app-'));
  const appDir = path.join(tmp, 'my-app');
  const run = runCli(['init', appDir, '--app']);
  assert.equal(run.status, 0, run.stderr);
  const agents = fs.readFileSync(path.join(appDir, 'AGENTS.md'), 'utf8');
  assert.equal(agents, renderScaffoldAgentsMarkdown(),
    'the app carries exactly what the generator produces at init time');
  assert.ok(Buffer.byteLength(agents, 'utf8') < BUDGET_BYTES, 'and it fits the budget');
  assert.deepEqual(listedCodes(agents), Object.keys(DIAGNOSTIC_CODES));
});

test('scaffold AGENTS.md: plain init writes the same generated file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rangular-agents-plain-'));
  const dir = path.join(tmp, 'plain');
  const run = runCli(['init', dir]);
  assert.equal(run.status, 0, run.stderr);
  const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
  assert.equal(agents, renderScaffoldAgentsMarkdown(),
    'plain init carries the same brief as the Expo scaffold');
  assert.ok(!fs.existsSync(path.join(dir, 'package.json')),
    'plain init still writes no package.json');
});
