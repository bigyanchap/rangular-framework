import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTemplate, printAst } from '../packages/compiler/src/index';
import { ElementNode } from '../packages/compiler/src/template/ast';

function firstElement(html: string): ElementNode {
  const { root } = parseTemplate(html);
  return root.children[0] as ElementNode;
}

test('parses nested elements', () => {
  const { root, diagnostics } = parseTemplate('<div><p>Hello</p><span>World</span></div>');
  assert.equal(diagnostics.filter((d) => d.severity === 'error').length, 0);
  const div = root.children[0] as ElementNode;
  assert.equal(div.tag, 'div');
  assert.equal(div.children.length, 2);
  assert.equal((div.children[0] as ElementNode).tag, 'p');
});

test('splits interpolation in text', () => {
  const p = firstElement('<p>Hello {{ name }}, you have {{ count }} mails</p>');
  const text = p.children[0];
  assert.equal(text.type, 'text');
  if (text.type === 'text') {
    assert.deepEqual(
      text.parts.map((x) => x.type),
      ['static', 'expr', 'static', 'expr', 'static'],
    );
    assert.equal(text.parts[1].type === 'expr' && text.parts[1].expression, 'name');
  }
});

function textOf(el: ElementNode): string {
  return el.children
    .map((n) => {
      if (n.type === 'text') return n.parts.map((p) => (p.type === 'static' ? p.value : '')).join('');
      return textOf(n as ElementNode);
    })
    .join('');
}

test('a space between text and an inline element inside a text block survives', () => {
  // The welcome title case: "Welcome to " loses its trailing space
  // to a plain trim and the line reads "Welcome toRangular". Inside
  // a text block the edge whitespace is a real space (Angular keeps
  // one space there), so the parser keeps exactly one.
  const h1 = firstElement('<h1>Welcome to <span class="red">Rangular</span></h1>');
  assert.equal(textOf(h1), 'Welcome to Rangular');
  const p = firstElement('<p>Hello <span>big</span> world</p>');
  assert.equal(textOf(p), 'Hello big world');
  const spans = firstElement('<p><span>one</span> <span>two</span></p>');
  assert.equal(textOf(spans), 'one two');
});

test('the kept boundary space attaches to the start of the following run (1.2.0)', () => {
  // React Native drops a space at the end of a text piece where
  // the next piece begins (the 1.1.2 welcome title rendered
  // "toRangular" on device while the compiled text held the
  // space), so the kept space now opens the following element's
  // first run instead of closing the preceding one. textOf above
  // still reads the same line; these pins hold WHERE the space
  // lives.
  const h1 = firstElement('<h1>Welcome to <span class="red">Rangular</span></h1>');
  const lead = h1.children[0];
  assert.equal(lead.type, 'text');
  if (lead.type === 'text') {
    assert.deepEqual(lead.parts.map((p) => (p.type === 'static' ? p.value : '')), ['Welcome to']);
  }
  const span = h1.children[1] as ElementNode;
  const spanText = span.children[0];
  assert.equal(spanText.type, 'text');
  if (spanText.type === 'text') {
    assert.deepEqual(spanText.parts.map((p) => (p.type === 'static' ? p.value : '')), [' Rangular']);
  }
  // The element-to-element case moves the same way.
  const spans = firstElement('<p><span>one</span> <span>two</span></p>');
  const second = spans.children[1] as ElementNode;
  const secondText = second.children[0];
  assert.equal(secondText.type, 'text');
  if (secondText.type === 'text') {
    assert.deepEqual(secondText.parts.map((p) => (p.type === 'static' ? p.value : '')), [' two']);
  }
  // A following element with no text run (an icon) keeps the
  // space on the preceding run's end: there is no following
  // piece for it to join.
  const withIcon = firstElement('<p>Hello <icon name="home"></icon></p>');
  const before = withIcon.children[0];
  assert.equal(before.type, 'text');
  if (before.type === 'text') {
    assert.deepEqual(before.parts.map((p) => (p.type === 'static' ? p.value : '')), ['Hello ']);
  }
});

test('layout whitespace in containers is still trimmed away', () => {
  // Outside a text block nothing changes: edge whitespace in a
  // section is layout, and whitespace between two cards never
  // becomes a text node.
  const section = firstElement('<section>\n  <p>One</p>\n  <p>Two</p>\n</section>');
  assert.equal(section.children.length, 2);
  const p = firstElement('<p>\n  Padded text\n</p>');
  assert.equal(textOf(p), 'Padded text');
});

test('stores [prop] bindings', () => {
  const btn = firstElement('<button [disabled]="isOff">Go</button>');
  assert.deepEqual(btn.propBindings, [{ name: 'disabled', expression: 'isOff' }]);
});

test('stores (event) bindings', () => {
  const btn = firstElement('<button (click)="save($event)">Go</button>');
  assert.deepEqual(btn.eventBindings, [{ name: 'click', expression: 'save($event)' }]);
});

test('stores *ngIf and *ngFor as structural directives', () => {
  const div = firstElement('<div *ngIf="ready">x</div>');
  assert.deepEqual(div.structural, { name: 'ngIf', expression: 'ready' });
  const li = firstElement('<li *ngFor="let item of items">x</li>');
  assert.equal(li.structural?.name, 'ngFor');
  assert.match(li.structural?.expression ?? '', /let item of items/);
});

test('handles self-closing tags and comments', () => {
  const { root, diagnostics } = parseTemplate('<div><!-- note --><br/><img src="a.png"/></div>');
  assert.equal(diagnostics.filter((d) => d.severity === 'error').length, 0);
  const div = root.children[0] as ElementNode;
  assert.deepEqual(div.children.map((c) => (c as ElementNode).tag), ['br', 'img']);
});

test('mismatched closing tag produces a diagnostic with line/column', () => {
  const { diagnostics } = parseTemplate('<div>\n  <p>hi</div>');
  const mismatch = diagnostics.find((d) => d.code === 'TPL_MISMATCH');
  assert.ok(mismatch, 'expected a TPL_MISMATCH diagnostic');
  assert.equal(mismatch?.line, 2);
  assert.ok((mismatch?.column ?? 0) >= 1);
});

test('printAst renders an indented tree (M0)', () => {
  const { root } = parseTemplate('<screen><h1>{{ title }}</h1></screen>');
  const out = printAst(root);
  assert.match(out, /<screen>/);
  assert.match(out, /\n {2}<h1>/);
  assert.match(out, /text "\{\{ title \}\}"/);
});
