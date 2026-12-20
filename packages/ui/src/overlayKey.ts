/**
 * The overlay content key (sheet chips fix, 2026-12-20).
 *
 * Overlays (sheet, dialog, drawer, lightbox) register their tree
 * into the screen overlay slot while open, keyed on the tree's
 * content, so a re-render with the same content cannot loop the
 * registration. The key must therefore change whenever anything
 * visible inside the overlay changes, and stay still when nothing
 * visible changed.
 *
 * The first key walked element types and scalar props only. A
 * selection shown by style alone was invisible to it: the starter
 * Todo sheet's Low, Medium and High chips compile to sections
 * whose only change on tap is the style array (the chip-on style
 * joins or leaves), so the key never moved, the screen kept the
 * first slotted tree, and the chips stayed stuck on Medium on the
 * phone. The key now serializes the style prop by value as well.
 *
 * Animated values inside a style (the sheet backdrop opacity, the
 * panel slide) are not plain data and are recreated on every
 * render; they contribute a constant marker, never their identity
 * or current value, so the key cannot churn while an animation
 * runs or a render repeats.
 */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** A style prop by value: numbers (registered StyleSheet ids),
 * plain style objects, and arrays of them. Anything else (an
 * Animated value, an interpolation, a style function) is a
 * constant marker, so it can neither churn the key nor hide a
 * plain style change beside it. */
export function styleKeyOf(value: unknown, depth = 0): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((v) => styleKeyOf(v, depth + 1)).join(',') + ']';
  }
  if (isPlainObject(value) && depth < 4) {
    return '{' + Object.keys(value).sort()
      .map((k) => k + '=' + styleKeyOf(value[k], depth + 1))
      .join(',') + '}';
  }
  return '<style>';
}

/** A React element, duck-typed: this helper stays dependency
 * free (the repo carries no React types), and an element is an
 * object with a type, props, and React's $$typeof symbol. */
function isElement(node: unknown): node is { type: unknown; props?: Record<string, unknown> } {
  return typeof node === 'object' && node !== null
    && 'type' in node && 'props' in node
    && typeof (node as any).$$typeof === 'symbol';
}

/** A content key for an overlay tree: element types, scalar
 * props, and style props by value, walked recursively, so any
 * visible change inside the overlay changes the key and the
 * slotted copy follows it. */
export function overlayKeyOf(node: unknown, depth = 0): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map((n) => overlayKeyOf(n, depth)).join(';');
  if (!isElement(node) || depth > 12) return '';
  const el = node;
  const typeName = typeof el.type === 'function'
    ? ((el.type as any).name ?? 'el')
    : String(el.type);
  const scalars = Object.entries(el.props ?? {})
    .filter(([k, v]) => k !== 'children'
      && (v === null || ['string', 'number', 'boolean'].includes(typeof v) || k === 'style'))
    .map(([k, v]) => k === 'style' ? `style=${styleKeyOf(v)}` : `${k}=${String(v)}`)
    .join(',');
  return `${typeName}(${scalars})[${overlayKeyOf(el.props?.children, depth + 1)}]`;
}
