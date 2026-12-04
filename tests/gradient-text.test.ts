import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { compileComponent, CompileResult } from '../packages/compiler/src/compile';
import { renderPreview } from '../packages/compiler/src/preview/renderPreview';
import { buildStyleSnapshot } from '../packages/compiler/src/preview/styleSnapshot';

// The gradient-text example (1.2.0): the tiny example and its
// goldens, the Feature playbook's proof shape. The example
// compiles with zero diagnostics, its compiled structure carries
// the textGradient props, and both preview layers paint the
// gradient clipped to the text.

const ROOT = path.join(__dirname, '..', '..');

function compileExample(name: string): { dir: string; result: CompileResult } {
  const dir = path.join(ROOT, 'examples', name);
  const entry = path.join(dir, `${name}.component.ts`);
  const result = compileComponent({
    tsSource: fs.readFileSync(entry, 'utf8'),
    fileName: entry,
    resolveFile: (rel) => {
      const p = path.join(dir, rel);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
    },
    resolveImport: (spec, importer) => {
      const base = path.resolve(path.dirname(importer), spec);
      for (const cand of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          return { source: fs.readFileSync(cand, 'utf8'), fileName: cand };
        }
      }
      return undefined;
    },
  });
  return { dir, result };
}

function previewOf(result: CompileResult): string {
  return renderPreview(result.component!, result.ast!, {
    children: result.children,
    services: result.services,
    routes: result.routes,
    pipes: result.pipes,
    directives: result.directives,
  });
}

test('gradient-text example: compiles clean, goldens and snapshot are current', () => {
  const { dir, result } = compileExample('gradient-text');
  assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  const code = result.code!;
  assert.match(code, /<RgText[^>]*textGradient/);
  assert.match(code, /from="#a52a3a"/);
  assert.match(code, /via="accent"/);
  const committed = fs.readFileSync(path.join(dir, 'gradient-text.component.tsx'), 'utf8');
  assert.equal(code, committed, 'gradient-text golden drifted; regenerate it with the CLI if intended');
  const snap = buildStyleSnapshot('gradient-text', result.component!, result.ast!, result.css!, result.children);
  assert.deepEqual(snap, JSON.parse(fs.readFileSync(path.join(dir, 'styles.snapshot.json'), 'utf8')));
  const committedPreview = fs.readFileSync(path.join(dir, 'preview.html'), 'utf8');
  assert.equal(previewOf(result), committedPreview, 'gradient-text preview drifted; regenerate it with the CLI if intended');
});

test('gradient-text example: the preview paints the gradient clipped to the text', () => {
  const { result } = compileExample('gradient-text');
  const paint = previewOf(result).split('<script>')[0];
  assert.ok(paint.includes('linear-gradient(115deg, #a52a3a'), 'the maroon stops paint the heading');
  assert.ok(paint.includes('background-clip: text'), 'the gradient clips to the letters');
  assert.ok(paint.includes('color: transparent'), 'the letter fill is the gradient, not a colour');
  assert.ok(paint.includes('linear-gradient(115deg, #4b4b55'), 'the obsidian stops paint the paragraph');
  assert.ok(paint.includes('var(--role-primary)'), 'role stops resolve to theme variables');
});
