import { Diagnostic, error, warning } from '../diagnostics';
import { ElementNode, SourcePos, TemplateNode, TemplateRoot, TextNode, TextPart } from './ast';

export interface ParseResult {
  root: TemplateRoot;
  diagnostics: Diagnostic[];
}

const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'meta', 'link']);

/**
 * Recursive-descent parser for Rangular templates.
 * Handles nested + self-closing elements, static attributes, [prop] bindings,
 * (event) bindings, *structural directives, #ref variables, comments
 * (dropped) and {{ interpolation }} inside text. Malformed markup yields
 * diagnostics with line/column, the parser recovers instead of throwing.
 */
export function parseTemplate(source: string): ParseResult {
  const diagnostics: Diagnostic[] = [];
  let i = 0;
  let line = 1;
  let column = 1;

  const pos = (): SourcePos => ({ line, column });
  const eof = () => i >= source.length;
  const startsWith = (s: string) => source.startsWith(s, i);

  function advance(n: number): string {
    const taken = source.slice(i, i + n);
    for (const ch of taken) {
      if (ch === '\n') { line++; column = 1; } else column++;
    }
    i += n;
    return taken;
  }

  function skipWhitespace(): void {
    while (!eof() && /\s/.test(source[i])) advance(1);
  }

  function readWhile(pred: (ch: string) => boolean): string {
    let out = '';
    while (!eof() && pred(source[i])) out += advance(1);
    return out;
  }

  function splitInterpolation(text: string, at: SourcePos): TextPart[] {
    const parts: TextPart[] = [];
    let rest = text;
    for (;;) {
      const open = rest.indexOf('{{');
      if (open === -1) break;
      const close = rest.indexOf('}}', open + 2);
      if (close === -1) {
        diagnostics.push(error('TPL_INTERPOLATION', 'Unclosed {{ interpolation }}', at.line, at.column, 'Close the interpolation with }}, e.g. {{ title }}'));
        break;
      }
      if (open > 0) parts.push({ type: 'static', value: rest.slice(0, open) });
      parts.push({ type: 'expr', expression: rest.slice(open + 2, close).trim() });
      rest = rest.slice(close + 2);
    }
    if (rest) parts.push({ type: 'static', value: rest });
    return parts;
  }

  function parseText(): TextNode | undefined {
    const at = pos();
    let raw = '';
    while (!eof() && source[i] !== '<') raw += advance(1);
    if (raw === '') return undefined;
    // Pure layout whitespace between elements is not content. The
    // node is still returned, marked wsOnly, so the boundary-space
    // pass in parseNodes can keep a single space where the
    // whitespace separates two inline elements inside a text
    // block; everywhere else the pass drops it, exactly as before.
    if (raw.trim() === '') {
      return { type: 'text', parts: [], pos: at, wsOnly: true };
    }
    const trimmed = raw.trim();
    return {
      type: 'text',
      parts: splitInterpolation(trimmed, at),
      pos: at,
      leadWs: /^\s/.test(raw),
      tailWs: /\s$/.test(raw),
    };
  }

  // The elements whose children form one text run: a heading, a
  // paragraph, a label, a code block, a span, a button's label.
  // Inside these, whitespace at a text run's edge, where the run
  // touches an element sibling, is a real space the author typed
  // ("Welcome to <span>Rangular</span>"), and Angular keeps one
  // space there. Everywhere else (sections, cards, the root),
  // edge whitespace is layout and is trimmed, as it always was.
  const TEXT_FLOW_TAGS = new Set(['h1', 'h2', 'h3', 'p', 'label', 'span', 'code', 'button']);

  function finishNodes(nodes: TemplateNode[], parentTag: string | undefined): TemplateNode[] {
    const textFlow = parentTag !== undefined && TEXT_FLOW_TAGS.has(parentTag);
    const isWsOnly = (n: TemplateNode): boolean => n.type === 'text' && !!(n as TextNode).wsOnly;
    // The first text run inside an element, walking the first
    // child chain down: the run a boundary space moves to when it
    // leaves the end of the run before the element (see the
    // boundary pass below for why the space moves at all).
    const firstTextRun = (el: ElementNode): TextNode | undefined => {
      let level: TemplateNode[] = el.children;
      for (;;) {
        const first = level.find((n) => !isWsOnly(n));
        if (!first) return undefined;
        if (first.type === 'text') return first as TextNode;
        level = (first as ElementNode).children;
      }
    };
    const prependSpace = (text: TextNode): void => {
      const head = text.parts[0];
      if (head && head.type === 'static') head.value = ' ' + head.value;
      else text.parts.unshift({ type: 'static', value: ' ' });
    };
    const kept: TemplateNode[] = [];
    for (let idx = 0; idx < nodes.length; idx++) {
      const node = nodes[idx];
      if (isWsOnly(node)) {
        if (textFlow) {
          const prev = nodes.slice(0, idx).reverse().find((n) => !isWsOnly(n));
          const next = nodes.slice(idx + 1).find((n) => !isWsOnly(n));
          if (prev?.type === 'element' && next?.type === 'element') {
            // The space between two inline elements moves into
            // the following element's first run, the same rule
            // the tailWs case below follows; only when that
            // element holds no text run does a standalone space
            // node stay between them.
            const run = firstTextRun(next as ElementNode);
            if (run) prependSpace(run);
            else kept.push({ type: 'text', parts: [{ type: 'static', value: ' ' }], pos: (node as TextNode).pos });
          }
        }
        continue;
      }
      kept.push(node);
    }
    if (!textFlow) {
      for (const n of kept) {
        if (n.type === 'text') {
          delete (n as TextNode).leadWs;
          delete (n as TextNode).tailWs;
          delete (n as TextNode).wsOnly;
        }
      }
      return kept;
    }
    // Text runs that ended up adjacent (a dropped comment can
    // split one run into two) merge back into one; the seam takes
    // a single space when either side carried whitespace.
    const merged: TemplateNode[] = [];
    for (const node of kept) {
      const last = merged[merged.length - 1];
      if (last && last.type === 'text' && node.type === 'text') {
        const a = last as TextNode;
        const b = node as TextNode;
        if (a.tailWs || b.leadWs) {
          const tail = a.parts[a.parts.length - 1];
          if (tail && tail.type === 'static') tail.value += ' ';
          else a.parts.push({ type: 'static', value: ' ' });
        }
        a.parts.push(...b.parts);
        a.tailWs = b.tailWs;
        continue;
      }
      merged.push(node);
    }
    // The boundary spaces themselves: one space at an edge that
    // touched an element sibling through whitespace.
    for (let idx = 0; idx < merged.length; idx++) {
      const node = merged[idx];
      if (node.type !== 'text') continue;
      const text = node as TextNode;
      const prev = merged[idx - 1];
      const next = merged[idx + 1];
      if (text.leadWs && prev?.type === 'element') {
        const head = text.parts[0];
        if (head && head.type === 'static') head.value = ' ' + head.value;
        else text.parts.unshift({ type: 'static', value: ' ' });
      }
      if (text.tailWs && next?.type === 'element') {
        // The space attaches to the START of the following
        // element's first text run, not the end of this one
        // (1.2.0): React Native drops a space at the end of a
        // text piece where the next piece begins, so the 1.1.2
        // shape compiled "Welcome to " and the phone rendered
        // "Welcome toRangular" while the preview kept the
        // space. A leading space on the following piece
        // survives both renderers. When the following element
        // holds no text run (an icon, an empty span), the space
        // stays on this run's end, as before: there is no
        // following piece for it to join.
        const run = firstTextRun(next as ElementNode);
        if (run) prependSpace(run);
        else {
          const tail = text.parts[text.parts.length - 1];
          if (tail && tail.type === 'static') tail.value += ' ';
          else text.parts.push({ type: 'static', value: ' ' });
        }
      }
      delete text.leadWs;
      delete text.tailWs;
      delete text.wsOnly;
    }
    return merged;
  }

  function skipComment(): void {
    const end = source.indexOf('-->', i + 4);
    if (end === -1) { advance(source.length - i); return; }
    advance(end + 3 - i);
  }

  function parseElement(): ElementNode | undefined {
    const at = pos();
    advance(1); // '<'
    const tag = readWhile((c) => /[A-Za-z0-9_-]/.test(c));
    if (!tag) {
      diagnostics.push(error('TPL_TAG', 'Expected a tag name after <', at.line, at.column, 'Write a real element, e.g. <p>text</p>; a literal < in text is not supported'));
      return undefined;
    }
    const el: ElementNode = {
      type: 'element', tag, attrs: {}, booleanAttrs: [],
      propBindings: [], twoWayBindings: [], eventBindings: [], children: [], pos: at,
    };

    let selfClosing = false;
    for (;;) {
      skipWhitespace();
      if (eof()) {
        diagnostics.push(error('TPL_UNCLOSED', `Element <${tag}> is never closed`, at.line, at.column, `Close the element with </${tag}> or make it self-closing: <${tag} />`));
        return el;
      }
      if (startsWith('/>')) { advance(2); selfClosing = true; break; }
      if (source[i] === '>') { advance(1); break; }
      parseAttribute(el);
    }
    if (selfClosing || VOID_TAGS.has(tag)) return el;

    el.children = parseNodes(tag, at);
    return el;
  }

  function parseAttribute(el: ElementNode): void {
    const at = pos();
    // Attribute names may start with *, [, ( or # and contain word chars, -, ., [ ] ( ).
    const name = readWhile((c) => /[A-Za-z0-9_\-\.\*\[\]\(\)#]/.test(c));
    if (!name) {
      diagnostics.push(error('TPL_ATTR', 'Could not parse an attribute', at.line, at.column, 'Write attributes as name="value", [prop]="expr", (event)="handler()" or *ngIf="cond"'));
      advance(1);
      return;
    }
    skipWhitespace();
    let value: string | undefined;
    if (!eof() && source[i] === '=') {
      advance(1);
      skipWhitespace();
      const quote = source[i];
      if (quote === '"' || quote === "'") {
        advance(1);
        let v = '';
        while (!eof() && source[i] !== quote) v += advance(1);
        if (!eof()) advance(1); // closing quote
        value = v;
      } else {
        value = readWhile((c) => !/[\s>]/.test(c));
      }
    }

    if (name.startsWith('*')) {
      const directive = { name: name.slice(1), expression: value ?? '' };
      if (el.structural) {
        // One structural directive per element (the Angular rule, and
        // this AST stores exactly one): the first wins, each later one
        // is dropped with a warning instead of silently overwriting
        // the first, which used to emit the loop variable outside its
        // map (or drop the condition) with no diagnostic at all.
        (el.droppedStructural ??= []).push(directive);
        diagnostics.push(warning(
          'TPL_STRUCTURAL_MULTIPLE',
          `<${el.tag}> carries *${el.structural.name} and *${directive.name}; only the first (*${el.structural.name}) is kept and *${directive.name} is dropped`,
          at.line, at.column,
          `Put one structural directive per element: nest one element inside the other, e.g. <div *ngFor="let item of items"><p *ngIf="item.ready">...</p></div>`,
        ));
      } else {
        el.structural = directive;
      }
    } else if (name.startsWith('[(') && name.endsWith(')]')) {
      // Two-way binding [(name)]="expr" (Stage 8): its own list, because
      // codegen must write back, not just bind one way.
      el.twoWayBindings.push({ name: name.slice(2, -2), expression: value ?? '' });
    } else if (name.startsWith('[') && name.endsWith(']')) {
      el.propBindings.push({ name: name.slice(1, -1), expression: value ?? '' });
    } else if (name.startsWith('(') && name.endsWith(')')) {
      el.eventBindings.push({ name: name.slice(1, -1), expression: value ?? '' });
    } else if (name.startsWith('#')) {
      el.ref = name.slice(1);
      // #email="ngModel": the value names what the reference exports.
      if (value !== undefined) el.refExport = value;
    } else if (value === undefined) {
      el.booleanAttrs.push(name);
    } else {
      el.attrs[name] = value;
    }
  }

  function parseNodes(untilTag: string | undefined, openPos: SourcePos): TemplateNode[] {
    const nodes: TemplateNode[] = [];
    while (!eof()) {
      if (startsWith('<!--')) { skipComment(); continue; }
      if (startsWith('</')) {
        const at = pos();
        advance(2);
        const closing = readWhile((c) => /[A-Za-z0-9_-]/.test(c));
        skipWhitespace();
        if (!eof() && source[i] === '>') advance(1);
        if (untilTag === undefined) {
          diagnostics.push(error('TPL_CLOSE', `Unexpected closing tag </${closing}>`, at.line, at.column, `Remove the stray </${closing}> or add its opening <${closing}> before it`));
          return finishNodes(nodes, untilTag);
        }
        if (closing !== untilTag) {
          diagnostics.push(error(
            'TPL_MISMATCH',
            `Expected </${untilTag}> but found </${closing}>`,
            at.line, at.column,
            VOID_TAGS.has(closing.toLowerCase())
              ? `<${closing}> is a void element and takes no closing tag; remove the </${closing}>`
              : `Close <${untilTag}> with </${untilTag}>, check for a missing or mis-nested closing tag above`,
          ));
        }
        return finishNodes(nodes, untilTag);
      }
      if (source[i] === '<') {
        const el = parseElement();
        if (el) nodes.push(el);
        continue;
      }
      const text = parseText();
      if (text) nodes.push(text);
    }
    if (untilTag !== undefined) {
      diagnostics.push(error('TPL_UNCLOSED', `Element <${untilTag}> is never closed`, openPos.line, openPos.column, `Add the missing closing tag </${untilTag}>`));
    }
    return finishNodes(nodes, untilTag);
  }

  const children = parseNodes(undefined, { line: 1, column: 1 });
  return { root: { type: 'root', children }, diagnostics };
}
