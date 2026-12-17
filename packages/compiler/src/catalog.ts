import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { DIAGNOSTIC_CODES } from './diagnostics';
import { EVENT_PROPS, TAG_MAP } from './codegen/generate';
import {
  colours,
  elevation,
  radius,
  radiusScale,
  spacing,
  spacingScale,
  themes,
  typeScale,
} from '../../ui/src/tokens';
import { ICON_NAMES } from '../../ui/src/icons';

/**
 * The machine-readable catalog of everything an author (human or AI) can
 * use in Rangular source, generated FROM the code, never hand-maintained:
 *
 *  - tags:        TAG_MAP in codegen/generate.ts (the same table codegen renders from)
 *  - primitives:  prop names parsed from packages/ui/src/primitives.tsx with
 *                 the TypeScript compiler API. The primitives are deliberately
 *                 typed `any` (shipped source), so the destructured parameter
 *                 pattern of each exported Rg* function is the reliable,
 *                 drift-free source of prop names.
 *  - tokens:      imported from @rangular-framework/ui tokens and serialised.
 *  - icons:       ICON_NAMES from @rangular-framework/ui icons.ts, the same set the
 *                 compiler validates <icon> names against.
 *  - diagnostics: DIAGNOSTIC_CODES in diagnostics.ts.
 */

export interface CatalogTag {
  tag: string;
  component: string;
  from: '@rangular-framework/ui' | 'react-native';
  variant?: string;
}

export interface CatalogPrimitive {
  name: string;
  props: { name: string; type: string }[];
}

export interface Catalog {
  name: string;
  version: string;
  tags: CatalogTag[];
  events: { event: string; rnProp: string; note?: string }[];
  primitives: CatalogPrimitive[];
  icons: string[];
  tokens: {
    spacing: typeof spacing;
    spacingScale: number[];
    radius: typeof radius;
    radiusScale: number[];
    typeScale: typeof typeScale;
    colours: typeof colours;
    elevation: typeof elevation;
    themes: typeof themes;
  };
  diagnostics: { code: string; meaning: string }[];
}

/** Walk up from a start directory until packages/ui/src/primitives.tsx is found. */
export function findRepoRoot(startDir: string): string | undefined {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'packages', 'ui', 'src', 'primitives.tsx'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}

export function parsePrimitives(source: string, fileName = 'primitives.tsx'): CatalogPrimitive[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const primitives: CatalogPrimitive[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name && /^Rg[A-Z]/.test(node.name.text)
      && node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      const param = node.parameters[0];
      const props: { name: string; type: string }[] = [];
      if (param) {
        const typeText = param.type ? param.type.getText(sf) : 'any';
        if (ts.isObjectBindingPattern(param.name)) {
          for (const el of param.name.elements) {
            // A renamed destructure (`{ theme: mode }`) declares the
            // prop `theme` and binds it locally as `mode`; the catalog
            // lists the prop name callers actually pass, which is the
            // propertyName when one is written.
            const propName = el.propertyName ? el.propertyName.getText(sf) : el.name.getText(sf);
            props.push({ name: propName, type: typeText });
          }
        }
      }
      primitives.push({ name: node.name.text, props });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return primitives;
}

export function buildCatalog(options: { primitivesPath?: string; fromDir?: string } = {}): Catalog {
  let primitives: CatalogPrimitive[] = [];
  let version = '0.0.0';
  const primPath = options.primitivesPath
    ?? (() => {
      const root = findRepoRoot(options.fromDir ?? __dirname);
      return root ? path.join(root, 'packages', 'ui', 'src', 'primitives.tsx') : undefined;
    })();
  if (primPath && fs.existsSync(primPath)) {
    primitives = parsePrimitives(fs.readFileSync(primPath, 'utf8'), path.basename(primPath));
    const root = findRepoRoot(path.dirname(primPath));
    if (root) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
        if (typeof pkg.version === 'string') version = pkg.version;
      } catch { /* version stays 0.0.0 */ }
    }
  }

  const tags: CatalogTag[] = Object.entries(TAG_MAP).map(([tag, m]) => ({
    tag,
    component: m.component,
    from: m.fromUi ? '@rangular-framework/ui' : 'react-native',
    ...(m.variant ? { variant: m.variant } : {}),
  }));

  const events = Object.entries(EVENT_PROPS).map(([event, rnProp]) => ({ event, rnProp }));
  events.push({
    event: 'input',
    rnProp: 'onChangeText',
    note: 'On <input> only; on any other tag (input) maps to onInput and the compiler notes it has no standard RN prop.',
  } as { event: string; rnProp: string; note?: string });

  return {
    name: 'rangular-framework',
    version,
    tags,
    events,
    primitives,
    icons: [...ICON_NAMES],
    tokens: { spacing, spacingScale, radius, radiusScale, typeScale, colours, elevation, themes },
    diagnostics: Object.entries(DIAGNOSTIC_CODES).map(([code, meaning]) => ({ code, meaning })),
  };
}

export function renderCatalogMarkdown(catalog: Catalog): string {
  const lines: string[] = [];
  lines.push('# Rangular catalog');
  lines.push('');
  lines.push(`Generated by \`rangular catalog\` from the compiler, UI primitives and tokens, do not edit by hand. Version ${catalog.version}.`);
  lines.push('');
  lines.push('## Template tags');
  lines.push('');
  lines.push('| Tag | Generates | From | Text variant |');
  lines.push('|---|---|---|---|');
  for (const t of catalog.tags) {
    lines.push(`| \`<${t.tag}>\` | \`${t.component}\` | ${t.from} | ${t.variant ?? '-'} |`);
  }
  lines.push('');
  lines.push('Any other Capitalised or dashed tag is treated as an app component and passed through; any other lowercase tag warns (GEN_UNKNOWN_TAG) and becomes <View>.');
  lines.push('');
  lines.push('## Events');
  lines.push('');
  lines.push('| Template event | React Native prop |');
  lines.push('|---|---|');
  for (const e of catalog.events) {
    lines.push(`| \`(${e.event})\` | \`${e.rnProp}\`${e.note ? `, ${e.note}` : ''} |`);
  }
  lines.push('');
  lines.push('Any other (event) maps to on<Event> with a compiler comment that it has no standard RN prop.');
  lines.push('');
  lines.push('## Primitives and their props');
  lines.push('');
  lines.push('Props are parsed from `packages/ui/src/primitives.tsx`; the primitives are shipped source typed `any`, so every prop type is listed as `any`.');
  lines.push('');
  for (const p of catalog.primitives) {
    lines.push(`### ${p.name}`);
    lines.push('');
    if (!p.props.length) lines.push('No props.');
    for (const prop of p.props) lines.push(`- \`${prop.name}\`: ${prop.type}`);
    lines.push('');
  }
  lines.push('## Icons');
  lines.push('');
  lines.push(`Icons live in \`packages/ui/src/icons.ts\` as SVG path data (24 by 24 viewBox). \`<icon name="...">\` draws one of these ${catalog.icons.length} names; any other name is a GEN_ICON_UNKNOWN error whose JSON form carries this same list in \`validIcons\`.`);
  lines.push('');
  for (const name of catalog.icons) lines.push(`- \`${name}\``);
  lines.push('');
  lines.push('## Design tokens');
  lines.push('');
  lines.push(`- Spacing scale: ${catalog.tokens.spacingScale.join(', ')} (keys: ${Object.keys(catalog.tokens.spacing).join(', ')})`);
  lines.push(`- Radius scale: ${catalog.tokens.radiusScale.join(', ')} (keys: ${Object.keys(catalog.tokens.radius).join(', ')}; full = 9999)`);
  lines.push(`- Type scale: ${Object.entries(catalog.tokens.typeScale).map(([k, v]) => `${k} ${v.fontSize}/${v.lineHeight} w${v.fontWeight}`).join(' · ')}`);
  lines.push(`- Colour roles (same roles in light and dark): ${Object.keys(catalog.tokens.colours.light).join(', ')}`);
  lines.push(`- Elevation presets: ${Object.entries(catalog.tokens.elevation).map(([k, v]) => `${k} (elevation ${v.elevation})`).join(', ')}`);
  lines.push(`- Theming: \`<screen theme="dark">\` compiles to \`<RgScreen theme="dark">\`; primitives read the active theme from context (RgThemeProvider / useRgTheme in @rangular-framework/ui) and default to light. CSS spacing/radius/font-size values snap to the scales above (STYLE_OFF_SCALE).`);
  lines.push('');
  lines.push('Full token values (both colour modes, the light and dark theme objects, elevation presets) are in catalog.json.');
  lines.push('');
  lines.push('## Diagnostic codes');
  lines.push('');
  lines.push('| Code | Meaning |');
  lines.push('|---|---|');
  for (const d of catalog.diagnostics) lines.push(`| ${d.code} | ${d.meaning} |`);
  lines.push('');
  lines.push('Diagnostics also carry a `fix:` suggestion in human output and in `rangular build --json`.');
  lines.push('');
  return lines.join('\n');
}

/**
 * The AGENTS.md written into every scaffolded app by `rangular init`
 * (both the Expo scaffold and plain init), generated at init time
 * from the same data the catalog is generated from: the tag list
 * comes from TAG_MAP and the code list from DIAGNOSTIC_CODES, so
 * this file cannot drift from the compiler. A scaffolded app
 * carries no other guardrail file, so this is the whole brief a
 * coding agent gets: what Rangular is, the build and verify loop,
 * the subset rules that bite, every diagnostic code on one short
 * line, and where to read more. The budget is hard: under 9,000
 * bytes total, enforced by tests/scaffold-agents.test.ts, which is
 * why each code line carries a shortened form of the catalog
 * meaning. The diagnostic itself prints the full meaning and a
 * concrete fix, and the generated file says to apply that fix.
 */
export function renderScaffoldAgentsMarkdown(
  catalog?: Pick<Catalog, 'tags' | 'diagnostics'>,
): string {
  const tags = catalog?.tags ?? Object.keys(TAG_MAP).map((tag) => ({ tag }));
  const diagnostics = catalog?.diagnostics
    ?? Object.entries(DIAGNOSTIC_CODES).map(([code, meaning]) => ({ code, meaning }));
  const lines: string[] = [];
  lines.push('# Building this app with an AI assistant');
  lines.push('');
  lines.push('Rangular compiles Angular-style TypeScript (@Component classes,');
  lines.push('templates, dependency injection, services) to React Native .tsx');
  lines.push('for Expo. It is a subset of Angular, not all of it, and not');
  lines.push('React. Nothing fails silently: an unsupported construct produces');
  lines.push('a coded diagnostic with a fix. Apply it; do not work around it.');
  lines.push('');
  lines.push('## The verify loop');
  lines.push('');
  lines.push('1. Edit source in src/ (component .ts, template .html).');
  lines.push('2. Run `rangular build`, then look at the app on a phone (Expo Go).');
  lines.push('3. Run `rangular verify` before calling work done: one gate');
  lines.push('   (strict build, doctor, tests, render check). Only clean is done.');
  lines.push('4. `src/AppRoot.tsx` is generated: never edit it or any');
  lines.push('   generated .tsx by hand. Change source, rebuild.');
  lines.push('');
  lines.push('## Rules that bite');
  lines.push('');
  lines.push('- No DOM, no browser APIs. Templates use only the fixed tags below.');
  lines.push('- No separate CSS files: styles live inside @Component,');
  lines.push('  snapped to the design scales; colour roles, not hex.');
  lines.push('- One structural directive per element (*ngIf or *ngFor); nest.');
  lines.push('- Event bindings call methods, never assignments:');
  lines.push('  `(click)="save()"`, not `(click)="open = false"`. The method');
  lines.push('  must exist on the component; assign inside it.');
  lines.push('- Methods: statements, returns, ifs, consts. No loops (map,');
  lines.push('  filter, reduce), no new Date() (Date.now(), civil math).');
  lines.push('  Assign new lists/objects to fields; never mutate insides.');
  lines.push('- Forms only in supported shapes: [(ngModel)] on <input> to a');
  lines.push('  plain field, validators as attributes, or reactive');
  lines.push('  [formGroup] with formControlName.');
  lines.push('- Routing only in its supported shape: src/app.routes.ts, one');
  lines.push('  <router-outlet> in the root, routerLink on tappable blocks.');
  lines.push('  No guards, resolvers, lazy loading or child routes.');
  lines.push('- <datetime-picker> is an iOS wheel picker on both platforms:');
  lines.push('  bottom sheet with wheels, never a calendar or Android dialog.');
  lines.push('');
  lines.push(`Fixed tags (${tags.length}): ${tags.map((t) => t.tag).join(' ')}.`);
  lines.push('Other capitalised/dashed tags are app components; check tag');
  lines.push('props in catalog.md before writing one.');
  lines.push('');
  lines.push('## Diagnostic codes');
  lines.push('');
  lines.push(`All ${diagnostics.length} codes, shortened from the catalog. Each diagnostic`);
  lines.push('prints its full meaning and a fix: line; apply that fix.');
  lines.push('');
  for (const d of diagnostics) {
    lines.push(`- ${d.code}: ${shortenDiagnosticMeaning(d.meaning)}`);
  }
  lines.push('');
  lines.push('## Read more');
  lines.push('');
  lines.push('Framework repo (github.com/bigyanchap/rangular-framework):');
  lines.push('catalog.md (every tag, prop, icon, token, code),');
  lines.push('GUARDRAILS_FOR_VIBECODING.md (traps and fixes), docs/AI_GUIDE.md');
  lines.push('(the guide core; the full subset lives in the topic files');
  lines.push('under docs/ai-guide/, one file per topic).');
  lines.push('');
  return lines.join('\n');
}

/**
 * One short line from a catalog meaning: the first clause (before
 * the first semicolon or sentence end), filler phrases dropped,
 * then cut to fit the scaffold budget. A cut at a comma keeps a
 * complete clause; any other cut ends with an ellipsis, and an
 * opening bracket left unclosed by the cut is dropped with the
 * words after it. The full meaning stays in catalog.md and in the
 * diagnostic output, so nothing here is the only copy.
 */
function shortenDiagnosticMeaning(meaning: string): string {
  let s = meaning;
  let capitalise = false;
  if (s.startsWith('Doctor: ')) {
    s = s.slice('Doctor: '.length);
    capitalise = true;
  }
  s = s.split(';')[0];
  const sentenceEnd = s.indexOf('. ');
  if (sentenceEnd > 0) s = s.slice(0, sentenceEnd);
  const article = s.match(/^(A|An|The|a|an|the) /);
  if (article) {
    s = s.slice(article[0].length);
    capitalise = true;
  }
  s = s
    .replace(/ in (a|the|one) template/g, '')
    .replace(/ in this (version|compilation)/g, '')
    .replace(/ in the generated (code|component)/g, '')
    .replace(/ in one compilation/g, '')
    .replace(/\.$/, '')
    .trim();
  // Capitalise a plain first word, but leave camelCase names such
  // as ngModel and formControlName exactly as the catalog spells
  // them.
  if (capitalise && /^[a-z]/.test(s) && !/^[a-z]+[A-Z]/.test(s)) {
    s = s.charAt(0).toUpperCase() + s.slice(1);
  }
  const cap = 48;
  if (s.length > cap) {
    const cut = s.slice(0, cap);
    const comma = cut.lastIndexOf(',');
    if (comma >= 38) {
      s = cut.slice(0, comma);
    } else {
      const space = cut.lastIndexOf(' ');
      const head = (space > 20 ? cut.slice(0, space) : cut)
        .replace(/[,:(]$/, '')
        .replace(/ (and|or|the|a|an|to|of|in|on|with|that|is|are)$/, '');
      s = `${head}...`;
    }
    const open = s.lastIndexOf('(');
    if (open > 0 && !s.slice(open).includes(')')) {
      s = s.slice(0, open).replace(/[, ]+$/, '');
    }
  }
  return s;
}
