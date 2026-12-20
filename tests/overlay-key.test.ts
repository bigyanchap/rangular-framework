import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { overlayKeyOf, styleKeyOf } from '../packages/ui/src/overlayKey';

// The repo carries no React types; load the real React the same
// way the generated apps do, untyped.
const React: any = createRequire(__filename)('react');

/**
 * Sheet priority chips fix (2026-12-20, Bigyan's phone report):
 * in the starter Todo sample, the Add task sheet's Low, Medium
 * and High chips would not select; a new task stayed stuck on
 * Medium. The press fired and the state changed, but the sheet
 * tree is slotted into the screen overlay slot under a content
 * key, and the old key walked element types and scalar props
 * only. A chip selection changes only the style array, so the
 * key never moved, registration no-oped, and the screen kept
 * drawing the first tree. The key now serializes style by
 * value, while Animated values inside a style contribute a
 * constant marker so the key cannot churn per render.
 */

function RgSection(_props: any) { return null; }
function RgText(_props: any) { return null; }

const chip = { borderWidth: 1, borderColor: '#0b57d0', borderRadius: 9999, padding: 8 };
const chipOn = { backgroundColor: '#0b57d0' };
const chipText = { fontSize: 12, fontWeight: 700, color: '#0b57d0' };
const chipTextOn = { color: '#ffffff' };

// An Animated interpolation stand-in: a non-plain object, recreated
// on every render the way the sheet backdrop and panel styles are.
class FakeInterpolation {
  constructor(public value: number) {}
}

// The sheet tree shape as compiled: root, panel, wrap, chips row,
// chip, text. The panel style carries an animated transform.
function sheetTree(draftPrio: number) {
  const chipEl = (n: number, label: string) => React.createElement(RgSection,
    { onPress: () => {}, style: [chip, draftPrio === n ? chipOn : undefined] },
    React.createElement(RgText,
      { variant: 'bodyLarge', style: [chipText, draftPrio === n ? chipTextOn : undefined] },
      label));
  return React.createElement('View', { style: { position: 'absolute' } },
    React.createElement('AnimatedView',
      { style: [{ backgroundColor: '#ffffff' }, { transform: [{ translateY: new FakeInterpolation(0) }] }] },
      React.createElement(RgSection, { style: { gap: 12 } },
        React.createElement(RgSection, { style: { flexDirection: 'row', gap: 8 } },
          chipEl(0, 'Low'), chipEl(1, 'Medium'), chipEl(2, 'High')))));
}

test('sheet priority chips: a style-only selection change changes the overlay key', () => {
  const low = overlayKeyOf(sheetTree(0));
  const medium = overlayKeyOf(sheetTree(1));
  const high = overlayKeyOf(sheetTree(2));
  assert.notEqual(low, medium, 'Low and Medium must not share a key');
  assert.notEqual(medium, high, 'Medium and High must not share a key');
  assert.notEqual(low, high, 'Low and High must not share a key');
});

test('overlay key: the same content keys the same, animated styles do not churn it', () => {
  // Two renders of the same selection, each with a fresh animated
  // interpolation object, must key identically or registration
  // would loop.
  assert.equal(overlayKeyOf(sheetTree(1)), overlayKeyOf(sheetTree(1)));
  assert.equal(styleKeyOf({ opacity: new FakeInterpolation(0.32) }),
    styleKeyOf({ opacity: new FakeInterpolation(0.1) }),
    'animated values contribute a constant marker, never their value');
});

test('overlay key: scalar and text changes still change the key', () => {
  const a = React.createElement(RgText, { variant: 'body' }, 'Add a task');
  const b = React.createElement(RgText, { variant: 'body' }, 'Edit task');
  assert.notEqual(overlayKeyOf(a), overlayKeyOf(b));
  const on = React.createElement(RgSection, { checked: true, style: [chip] });
  const off = React.createElement(RgSection, { checked: false, style: [chip] });
  assert.notEqual(overlayKeyOf(on), overlayKeyOf(off));
});

test('style key: registered ids, plain objects and arrays serialize by value', () => {
  assert.equal(styleKeyOf([12, undefined]), styleKeyOf([12, undefined]));
  assert.notEqual(styleKeyOf([12, undefined]), styleKeyOf([12, 34]));
  assert.equal(styleKeyOf({ gap: 8, flexDirection: 'row' }),
    styleKeyOf({ flexDirection: 'row', gap: 8 }), 'key order does not matter');
  assert.notEqual(styleKeyOf([{ transform: [{ scale: 1 }] }]),
    styleKeyOf([{ transform: [{ scale: 0.95 }] }]));
  assert.equal(styleKeyOf(undefined), '');
  assert.equal(styleKeyOf(null), '');
});
