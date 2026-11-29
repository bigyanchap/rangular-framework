import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Phone round (2026-11-18): three faults the tutorial app found
 * on a real phone that no web gate could see. The app bar's two
 * actions travel into the bar as one array and drew React's
 * unique key warning; the scroll fade veil was six hard strips
 * and banded visibly over saturated content; the bottom bar sat
 * above a pale safe area strip with its own downward shadow on
 * it, which read as a seam. These guards pin the fixed shapes
 * in the primitives source.
 */

const ROOT = path.join(__dirname, '..', '..');
const primitivesSrc = fs.readFileSync(
  path.join(ROOT, 'packages', 'ui', 'src', 'primitives.tsx'), 'utf8');

test('app bar actions carry keys for the right zone array', () => {
  assert.ok(primitivesSrc.includes('key="action"'), 'first action is keyed');
  assert.ok(primitivesSrc.includes('key="action2"'), 'second action is keyed');
});

test('the scroll fade veil is one SVG gradient, never strips', () => {
  assert.ok(!primitivesSrc.includes('VEIL_STEPS'), 'no strip table remains');
  assert.ok(primitivesSrc.includes('rgveil'), 'the veil gradient has its own id');
  assert.ok(primitivesSrc.includes('stopOpacity={0.96}'), 'the veil fades from near solid');
});

test('the menu backdrop fades to the shared scrim opacity, never solid black', () => {
  const menuFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgMenu('),
    primitivesSrc.indexOf('export function RgMenuItem'));
  assert.ok(
    menuFn.includes('outputRange: [0, 0.32]'),
    'the menu backdrop interpolates to the shared 0.32 dim');
  assert.ok(
    menuFn.includes('Animated.View style={[styles.overlayBackdrop, { opacity: backdropOpacity }]}'),
    'the menu backdrop is the animated dimmed backdrop');
  assert.ok(
    !menuFn.includes('<View style={styles.overlayBackdrop}>'),
    'no plain opaque backdrop remains in RgMenu');
});

test('the menu hangs beside the press that opened it', () => {
  assert.ok(primitivesSrc.includes('lastPressPoint'), 'presses leave a point for the menu');
  assert.ok(
    primitivesSrc.includes('notePressPoint(e); onPress(e)'),
    'sections and cards note the point as they fire');
  assert.ok(
    primitivesSrc.includes('notePressPoint(e); onPress?.(e)'),
    'buttons note the point as they fire');
  const menuFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgMenu('),
    primitivesSrc.indexOf('export function RgMenuItem'));
  assert.ok(menuFn.includes('measureInWindow'), 'the menu measures its root to place the panel');
  assert.ok(
    menuFn.includes("position: 'absolute', right: place.right, top: placedTop"),
    'the panel is placed at the noted press point');
  assert.ok(
    menuFn.includes('opacity: reveal ? progress : 0'),
    'the panel stays transparent until its position is final, so it never flashes in the wrong place');
  assert.ok(
    menuFn.includes('setTimeout(() => setReveal(true), 160)'),
    'a menu whose measure never answers is still shown');
});

test('the search pill is one tap target that focuses its field', () => {
  assert.ok(primitivesSrc.includes('pillRef'), 'the pill keeps a field ref');
  assert.ok(
    primitivesSrc.includes('pillRef.current?.focus()'),
    'a tap anywhere on the pill focuses the field');
});

test('the wash tokens exist in both themes and the tint bar wears the wash', () => {
  const tokensSrc = fs.readFileSync(
    path.join(ROOT, 'packages', 'ui', 'src', 'tokens.ts'), 'utf8');
  assert.ok((tokensSrc.match(/washFrom/g) ?? []).length >= 3, 'washFrom in the roles and both themes');
  assert.ok((tokensSrc.match(/primaryDeep/g) ?? []).length >= 3, 'primaryDeep in the roles and both themes');
  assert.ok(primitivesSrc.includes('rgwash'), 'the SoftFill gradient is defined');
  assert.ok(primitivesSrc.includes('slot.register(pinKey, bar, chrome, tint)'), 'the tint bar asks its screen for the wash');
  assert.ok(primitivesSrc.includes('headerWash'), 'the screen draws the wash as one layer');
  assert.ok(primitivesSrc.includes('c.washFrom : plain'), 'the tint bar lends the wash top as its chrome');
});

test('the search pill carries its own clear tap', () => {
  assert.ok(primitivesSrc.includes('accessibilityLabel="Clear search"'), 'the clear tap is labelled');
  assert.ok(primitivesSrc.includes("onChangeText?.('')"), 'tapping it empties the field through the value contract');
});

test('a card with a click is a pressable, a card without one is a surface', () => {
  assert.ok(primitivesSrc.includes('A card with a (click) is a Pressable'), 'the card honours onPress');
});

test('the entry screen persists across routes and resets scroll by key', () => {
  assert.ok(primitivesSrc.includes('scrollKey'), 'the screen takes a scroll key');
  assert.ok(
    primitivesSrc.includes('scrollTo({ y: 0, animated: false })'),
    'a key change scrolls the screen to the top without animation');
  assert.ok(primitivesSrc.includes('ref={scrollRef}'), 'the scroll view carries the ref');
});

test('content melts into a pinned bottom bar instead of being sliced by it', () => {
  assert.ok(primitivesSrc.includes('rgmelt'), 'the bottom melt gradient is defined');
  assert.ok(
    primitivesSrc.includes('(navs.length > 0 || bottomNode) ? (\n            <View pointerEvents="none" style={{ position: \'absolute\', bottom: 0, left: 0, right: 0, height: 24 }}'),
    'the melt rides the bottom of the scroll box when a bar is pinned');
});

test('the picker marks its centre row with two full-width lines and the bold follows the centre', () => {
  assert.ok(primitivesSrc.includes('pickerCenterLine'), 'the centre lines are styled in the shell');
  assert.ok(primitivesSrc.includes('pickerCenterLineTop: { top: 80 }'), 'the top line brackets the 40px centre row');
  assert.ok(primitivesSrc.includes('pickerCenterLineBottom: { top: 120 }'), 'the bottom line brackets the 40px centre row');
  assert.ok(!primitivesSrc.includes('wheelBandTop'), 'the stale per-wheel bands are gone');
  assert.ok(primitivesSrc.includes('setCenterIndex(idx)'), 'the bold row follows the row passing the centre while rolling');
});

test('the picker wheel ticks the selection haptic while rolling', () => {
  assert.ok(primitivesSrc.includes('tickWhileRolling'), 'the wheel tracks the row passing the centre');
  assert.ok(primitivesSrc.includes('tickedIndexRef'), 'the wheel remembers the last ticked row, so one roll ticks once per row');
  assert.ok(primitivesSrc.includes('onScroll={(e: any) => tickWhileRolling(e.nativeEvent.contentOffset.y)}'), 'the wheel scroll feeds the tick tracker');
});

test('the bottom nav answers a tab change with a haptic when asked', () => {
  assert.ok(primitivesSrc.includes('function fireSelectionHaptic()'), 'one shared selection haptic');
  assert.ok(
    primitivesSrc.includes('if (haptic && i !== active) fireSelectionHaptic();'),
    'the nav fires it on a real tab change only');
});

test('the filled button wears the primary gradient', () => {
  assert.ok(primitivesSrc.includes('function ButtonFill('), 'the button fill is defined');
  assert.ok(primitivesSrc.includes('[c.primaryHi, c.gradientVia, c.gradientFrom]'), 'the primary stops run light, brand base, brand deep');
  assert.ok(primitivesSrc.includes('stopColor={stops[1]}'), 'the middle stop is drawn at its offset');
});

test('every button colour role paints its own gradient stops', () => {
  for (const line of [
    '[c.secondaryHi, c.secondaryVia, c.secondaryDeep]',
    '[c.dangerHi, c.dangerVia, c.dangerDeep]',
    '[c.warningHi, c.warningVia, c.warningDeep]',
    '[c.successHi, c.successVia, c.successDeep]',
    '[c.neutralHi, c.neutralVia, c.neutralDeep]',
    '[c.disabledHi, c.disabledVia, c.disabledDeep]',
  ]) {
    assert.ok(primitivesSrc.includes(line), 'the stops resolve: ' + line);
  }
  assert.ok(primitivesSrc.includes('buttonSecondary: { borderWidth: 1, borderColor: c.secondaryBorder }'), 'the light member keeps a hairline border');
});

test('the button fill follows the corner radius the caller set', () => {
  assert.ok(primitivesSrc.includes('function ButtonFill({ stops, radius }: any)'), 'the fill takes a radius');
  assert.ok(primitivesSrc.includes('borderRadius: radius ?? t.radius.full'), 'the fill uses the given radius, the full curve by default');
  assert.ok(primitivesSrc.includes('const fillRadius = styleObj && typeof styleObj.borderRadius === \'number\' ? styleObj.borderRadius : theme.radius.full;'), 'the button resolves the fill radius from its style');
  assert.ok(primitivesSrc.includes('fillStops} radius={fillRadius} />'), 'the fill receives the resolved radius');
});

test('a button sized exactly by its caller gets compact padding and a centred label', () => {
  assert.ok(primitivesSrc.includes('buttonSized: { paddingHorizontal: t.spacing.sm, paddingVertical: t.spacing.sm }'), 'the compact padding style exists');
  assert.ok(primitivesSrc.includes('sized && !text ? styles.buttonSized : null'), 'sized buttons use the compact padding');
  assert.ok(primitivesSrc.includes("buttonLabelSized: { textAlign: 'center', flexShrink: 1 }"), 'the sized label centres and may shrink');
});

test('a section with a click is a pressable, never a silent drop', () => {
  assert.ok(primitivesSrc.includes('export function RgSection({ children, style, label, meta, icon, plain, onPress, onLongPress }: any)'), 'the section takes onPress');
  assert.ok(primitivesSrc.includes('<Pressable onPress={onPress ? (e: any) => { notePressPoint(e); onPress(e); } : undefined} onLongPress={onLongPress} style={({ pressed }) => [styles.section, style, pressed && styles.buttonPressed]}>'), 'the section renders a pressable when it carries a click');
});

test('the wheel follows iOS gesture rules: rest-only commits, no self-repositioning, fast deceleration', () => {
  assert.ok(primitivesSrc.includes('const committedIndexRef = useRef(-1)'), 'the wheel marks its own commits');
  assert.ok(primitivesSrc.includes('if (selectedIndex === committedIndexRef.current) return;'), 'the centring effect never answers a self-caused change');
  assert.ok(primitivesSrc.includes('decelerationRate="fast"'), 'the wheel decelerates fast, like a native picker');
  assert.ok(!primitivesSrc.includes('disableIntervalMomentum'), 'the paging prop is gone from the wheel');
  assert.ok(primitivesSrc.includes('const WheelRow = React.memo('), 'wheel rows are memoized, so a centre change re-renders two rows, not the whole wheel');
});

test('a list drops the hairline under its last row', () => {
  assert.ok(primitivesSrc.includes('lastInList'), 'rows know the last-in-list mark');
  assert.ok(primitivesSrc.includes('React.cloneElement'), 'the list marks its last row');
});

test('the bottom bar carries no shadow and the screen paints under it', () => {
  const navBlock = primitivesSrc.slice(
    primitivesSrc.indexOf('bottomNav: {'),
    primitivesSrc.indexOf('navItem: {'));
  assert.ok(!navBlock.includes('shadowOffset') && !navBlock.includes('shadowOpacity') && !navBlock.includes('shadowRadius'), 'the bottom bar style is shadow free');
  assert.ok(!navBlock.includes('elevation.level'), 'the bottom bar style is elevation free');
  assert.ok(
    primitivesSrc.includes('styles.bottomNav.backgroundColor'),
    'the screen paints the safe area strip in the bar colour');
});

test('the drawer panel top padding clears the status bar zone', () => {
  const body = primitivesSrc.split('drawerPanel: {')[1].split('},')[0];
  assert.ok(
    body.includes('paddingTop: t.spacing.xxxl + t.spacing.lg'),
    'the drawer starts below the clock, not at the screen top');
});

test('pickers dismiss the keyboard as they open', () => {
  const selectFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgSelect'),
    primitivesSrc.indexOf('export function RgStep'));
  assert.ok(selectFn.includes('Keyboard.dismiss()'), 'the select dismisses');
  const pickerFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgDateTimePicker'),
    primitivesSrc.indexOf('export function RgTabs'));
  assert.ok(pickerFn.includes('Keyboard.dismiss()'), 'the datetime picker dismisses');
});

test('a masked field caps its length at the pattern length', () => {
  assert.ok(
    primitivesSrc.includes('maxLength={mask ? String(mask).length : undefined}'),
    'the extra character is refused, never flashed and trimmed');
});

test('the list scroller nests and its refresh spinner wears the theme colour', () => {
  const listFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgList'),
    primitivesSrc.indexOf('export function RgRowAction'));
  assert.ok(listFn.includes('nestedScrollEnabled'), 'the list can own its drags inside a screen');
  assert.ok(listFn.includes('tintColor={tint} colors={[tint]}'), 'the spinner is themed');
});

test('the tooltip bubble is measured and clamped on screen, never centred', () => {
  const tipFn = primitivesSrc.slice(
    primitivesSrc.indexOf('function useTooltipBubble'),
    primitivesSrc.indexOf('export function RgButton'));
  assert.ok(tipFn.includes('measureInWindow'), 'the host is measured on show');
  assert.ok(tipFn.includes('screenW - 8 - bubbleW.current'), 'the bubble clamps to the right edge');
  assert.ok(tipFn.includes('opacity: placed ? 1 : 0'), 'the bubble waits for its offset before painting');
  assert.ok(tipFn.includes('width: bubbleWidth'), 'the bubble carries an explicit width, never capped by its host');
  const bubbleStyle = primitivesSrc.split('tooltipBubble: {')[1].split('},')[0];
  assert.ok(!bubbleStyle.includes("alignSelf: 'center'"), 'the bubble no longer centres on its host');
});

test('a refreshing list lends its pull to the screen that owns the gesture', () => {
  const listFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgList'),
    primitivesSrc.indexOf('export function RgRowAction'));
  assert.ok(listFn.includes('registerRefresh'), 'the list registers its refresh contract');
  const screenFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgScreen'),
    primitivesSrc.indexOf('export function RgAppbar'));
  assert.ok(screenFn.includes('listRefresh'), 'the screen holds the registered pull');
  assert.ok(screenFn.includes('listRefreshRef.current?.fire?.()'), 'the screen control fires the freshest handler');
  assert.ok(screenFn.includes('refreshMirrorTimer'), 'the registration mirror is coalesced per tick, so it cannot feed a render loop');
  assert.ok(screenFn.includes('Math.abs(y - scrollYRef.current) >= 1'), 'the veil state only moves on a real scroll change');
});

test('a paging list lends its end-reached to the screen that owns the scroll', () => {
  const listFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgList'),
    primitivesSrc.indexOf('export function RgRowAction'));
  assert.ok(listFn.includes('registerEndReached'), 'the list registers its end-reached contract');
  assert.ok(listFn.includes('registerEndReached({ onScroll: lentEndScroll })'), 'the registered entry carries the guarded end handler');
  assert.ok(listFn.includes('scrollControl?.registerEndReached'), 'the list lends only when a screen is there to lend to');
  const screenFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgScreen'),
    primitivesSrc.indexOf('export function RgAppbar'));
  assert.ok(screenFn.includes('listEndReachedRef'), 'the screen holds the registered end-reached');
  assert.ok(screenFn.includes('listEndReachedRef.current?.onScroll?.(e)'), 'the screen scroll runs the lent handler');
});

test('a paging list with the haptic attribute answers an end-reached with a selection haptic', () => {
  const listFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgList'),
    primitivesSrc.indexOf('export function RgRowAction'));
  assert.ok(listFn.includes('onEndReached, haptic }'), 'the list reads the haptic attribute');
  assert.ok(listFn.includes('if (haptic) fireSelectionHaptic();'), 'the end invoker ticks the haptic first');
  assert.ok(listFn.includes('endReachedScrollHandler(fireEndReached)'), 'the guarded end paths run the ticking invoker');
  assert.ok(listFn.includes('onEndReached={onEndReached ? fireEndReached : undefined}'), 'the FlatList path runs the same invoker');
  const screenFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgScreen'),
    primitivesSrc.indexOf('export function RgAppbar'));
  assert.ok(screenFn.includes('onEndReached, haptic, fade'), 'the screen reads the haptic attribute');
  assert.ok(screenFn.includes('if (haptic) fireSelectionHaptic();'), 'the screen end handler ticks the haptic first');
});

test('calendar cells hold one fixed height, so the selected row never sits lower', () => {
  assert.ok(
    primitivesSrc.includes("calendarCell: { width: '14.2857%', height: 44, alignItems: 'center', justifyContent: 'center' }"),
    'the calendar cell height is stated, never derived');
  assert.ok(
    !primitivesSrc.includes("calendarCell: { width: '14.2857%', aspectRatio"),
    'no aspectRatio cell remains to stretch with the selected disc');
  const previewSrc = fs.readFileSync(
    path.join(ROOT, 'packages', 'compiler', 'src', 'preview', 'renderPreview.ts'), 'utf8');
  assert.ok(
    previewSrc.includes('.calendar-cell { width: 14.2857%; display: flex; align-items: center; justify-content: center; height: 44px; }'),
    'the preview cell carries the same fixed height');
});

test('the colour picker builds any colour: swatches, a saturation square and a hue bar', () => {
  const paletteSrc = fs.readFileSync(
    path.join(ROOT, 'packages', 'ui', 'src', 'palette.ts'), 'utf8');
  assert.ok(paletteSrc.includes('export function hexToHsv'), 'the palette owns the hex to hsv conversion');
  assert.ok(paletteSrc.includes('export function hsvToHex'), 'the palette owns the hsv to hex conversion');
  assert.ok(paletteSrc.includes('HUE_STOPS'), 'the rainbow bar stops live with the data colours');
  assert.ok(primitivesSrc.includes('svSquare'), 'the sheet holds a saturation and value square');
  assert.ok(primitivesSrc.includes('hueBar'), 'the sheet holds a hue bar beside the square');
  assert.ok(primitivesSrc.includes('swatchRow'), 'the preset swatches sit in a row over the square');
  const pickerFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgColorPicker'),
    primitivesSrc.indexOf('export function RgCrumb'));
  assert.ok(pickerFn.includes('PanResponder'), 'the square and the bar are dragged, not just tapped');
  assert.ok(pickerFn.includes('nativeEvent.locationY'), 'the drags read the finger in local coordinates (0.6.2)');
  assert.ok(!pickerFn.includes('measureInWindow?.('), 'the picker never trusts a window measure taken while the sheet slides in (0.6.2)');
  assert.ok(pickerFn.includes('hexToHsv') && pickerFn.includes('hsvToHex'), 'the picker drafts in hsv and commits a hex');
  assert.ok(!primitivesSrc.includes('swatchWheel'), 'the colour wheel is gone');
  const previewSrc = fs.readFileSync(
    path.join(ROOT, 'packages', 'compiler', 'src', 'preview', 'renderPreview.ts'), 'utf8');
  assert.ok(previewSrc.includes('.sv-square') && previewSrc.includes('.hue-bar'), 'the preview sheet carries the same square and bar');
  assert.ok(!previewSrc.includes('swatch-wheel'), 'the preview wheel is gone too');
});

test('the editor is a framed block editor with its controls inside (0.6.0)', () => {
  assert.ok(primitivesSrc.includes("from './blocks'"), 'the editor reads the pure block model');
  assert.ok(primitivesSrc.includes('CHECKLIST_COLOR'), 'the checklist amber comes from the palette');
  const editorFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgEditor'),
    primitivesSrc.indexOf('export function RgImage'));
  assert.ok(editorFn.includes('editorFrame'), 'the editor renders inside one frame');
  assert.ok(editorFn.includes('editorChipsRow'), 'the style chips sit inside the frame head');
  assert.ok(editorFn.includes('editorToolsRow'), 'the parameter tools sit right below the chips');
  assert.ok(editorFn.includes('parseBlocks') && editorFn.includes('serializeBlocks'), 'the value stays one string through the model');
  assert.ok(editorFn.includes('toggleInline'), 'the mark buttons toggle through the model');
  assert.ok(editorFn.includes('toggleBlockDone'), 'the checklist ring ticks through the model');
  assert.ok(!editorFn.includes('Tap to add a block'), 'there is no add row: a new block is a new line in the field (0.6.1, his call)');
  assert.ok(editorFn.includes('clearTimer'), 'a blur settles the note only after a beat, so a tool tap never settles it first');
  assert.ok(editorFn.includes('const offs = blockOffsets(list)'), 'enterEdit places the caret from the current value offsets');
  assert.ok(editorFn.includes('toggleInlineInValue'), 'the mark buttons toggle in whole-note coordinates');
  assert.ok(editorFn.includes('fieldLines * 22'), 'the whole-note field stands at least as tall as its lines, wrapped lines counted, so no line hides inside it');
  assert.ok(primitivesSrc.includes("editorChipsRow: { flexDirection: 'row', flexWrap: 'wrap'"), 'the chips row wraps when the frame is narrow (his pick A)');
  assert.ok(primitivesSrc.includes("editorToolsRow: { flexDirection: 'row', flexWrap: 'wrap'"), 'the tools row wraps too');
  assert.ok(!editorFn.includes("tool('Bold'"), 'the old marks toolbar is gone');
  assert.ok(
    primitivesSrc.includes("fontFamily: Platform.OS === 'ios' ? 'Times New Roman' : 'serif'"),
    'the Italic tool wears the Times serif face');
  assert.ok(primitivesSrc.includes("fontStyle: 'italic', fontWeight: '700', fontSize: 17"), 'the Times I is italic');
  const previewSrc = fs.readFileSync(
    path.join(ROOT, 'packages', 'compiler', 'src', 'preview', 'renderPreview.ts'), 'utf8');
  assert.ok(previewSrc.includes('.editor-frame') && previewSrc.includes('.ed-ring'), 'the preview mirrors the frame and the rings');
  assert.ok(previewSrc.includes("font-family: 'Times New Roman', Times, serif"), 'the preview Italic tool wears Times too');
  assert.ok(previewSrc.includes('function __edParse'), 'the preview carries the block model mirror');
  assert.ok(previewSrc.includes('function __edToggleInValue'), 'the preview toggles marks in whole-note coordinates too');
  assert.ok(!previewSrc.includes('Tap to add a block'), 'the preview has no add row either');
  assert.ok(previewSrc.includes('.editor-chips { display: flex; flex-wrap: wrap;'), 'the preview chips row wraps too');
  assert.ok(previewSrc.includes('.editor-tools { display: flex; flex-wrap: wrap;'), 'the preview tools row wraps too');
  assert.ok(!previewSrc.includes('editor-area'), 'the old preview textarea editor is gone');
});

test('row avatar: a numeric avatarText stands whole, words cut to initials', () => {
  const rowStart = primitivesSrc.indexOf('export function RgRow');
  const rowSrc = primitivesSrc.slice(rowStart, rowStart + 6500);
  assert.ok(rowSrc.includes('/^\\d+$/.test(avatarRaw)'), 'RgRow keeps a numeric avatar label whole');
  assert.ok(rowSrc.includes('avatarLabel.length > 2 ? 11'), 'a three character label takes the smaller size');
});

test('otp: the hidden field joins the keyboard lift; the number pad carries a check accessory', () => {
  const otpStart = primitivesSrc.indexOf('export function RgOtp');
  const otpSrc = primitivesSrc.slice(otpStart, otpStart + 4200);
  assert.ok(otpSrc.includes('useKeyboardLift'), 'the OTP takes the shared lift hook');
  assert.ok(otpSrc.includes('liftAboveKeyboard(inputRef.current)'), 'the hidden field reports its node on focus, so the screen lifts the boxes above the keyboard');
  assert.ok(otpSrc.includes('InputAccessoryView'), 'the iOS accessory renders above the number pad');
  assert.ok(otpSrc.includes('Keyboard.dismiss'), 'the check disc dismisses the keyboard');
  assert.ok(otpSrc.includes('otpCheck'), 'the accessory carries the check disc');
});

test('calendar: the shown month follows an outside value change; the title opens the jump wheels', () => {
  const calStart = primitivesSrc.indexOf('export function RgCalendar');
  const calSrc = primitivesSrc.slice(calStart, calStart + 7000);
  assert.ok(calSrc.includes('lastValueRef'), 'the calendar tracks the last value it saw');
  assert.ok(calSrc.includes('calendarTitlePill'), 'the title is the jump pill');
  assert.ok(calSrc.includes('pickerYears(draft.year, today.year)'), 'the jump year wheel reuses the picker years');
  assert.ok(calSrc.includes('calendarCheck'), 'the jump carries its check disc');
});

test('a screen inside a screen renders embedded, with no scroller of its own', () => {
  const screenFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgScreen'),
    primitivesSrc.indexOf('function RgScreenBody'));
  assert.ok(screenFn.includes('useContext(RgScrollContext)'), 'the screen checks whether it sits inside another screen');
  assert.ok(screenFn.includes('RgScreenEmbedded'), 'a nested screen takes the embedded path');
  const embeddedFn = primitivesSrc.slice(
    primitivesSrc.indexOf('function RgScreenEmbedded'),
    primitivesSrc.indexOf('function RgScreenBody'));
  assert.ok(!embeddedFn.includes('<ScrollView'), 'the embedded screen renders no ScrollView');
  assert.ok(!embeddedFn.includes('<SafeAreaProvider'), 'the embedded screen adds no safe-area layer');
  assert.ok(!embeddedFn.includes('<RgScrollContext.Provider'), 'the embedded screen leaves the outer scroll control in place');
  assert.ok(embeddedFn.includes('RgThemeContext.Provider'), 'the embedded screen still provides its theme');
});

test('the end check replays on layout and content size, so a first page that fits still fills (lesson 81 Android: no scroll event while content fits)', () => {
  const bodyFn = primitivesSrc.slice(
    primitivesSrc.indexOf('function RgScreenBody'),
    primitivesSrc.indexOf('export function RgAppbar'));
  assert.ok(bodyFn.includes('onContentSizeChange'), 'the screen replays the end check when the content size changes');
  assert.ok(bodyFn.includes('listEndReachedRef.current?.onScroll?.(e)'), 'the replay reaches the lent list handler');
  assert.ok(bodyFn.includes('if (entry) endCheckRef.current?.()'), 'a list that registers after measuring still gets its fill check');
  const listFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgList'),
    primitivesSrc.indexOf('export function RgRowAction'));
  assert.ok(listFn.includes('runOwnEndCheck'), 'a list standing alone replays its own end check the same way');
});

test('wheel rows take one stable press handler, so a centre change re-renders two rows, not the whole wheel (year wheel lag and missing roll ticks on Android)', () => {
  assert.ok(!primitivesSrc.includes('onPressRow'), 'no per-row press closure remains');
  const wheelFn = primitivesSrc.slice(
    primitivesSrc.indexOf('function RgWheel'),
    primitivesSrc.indexOf('export function RgDateTimePicker'));
  assert.ok(wheelFn.includes('useCallback'), 'the row press handler is stable across renders');
  assert.ok(wheelFn.includes('onPressIndex={onPressIndex}'), 'rows receive the stable handler and their index');
});

test('row and section forward an author long press (longpress round)', () => {
  const rowFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgRow'),
    primitivesSrc.indexOf('export function RgOutlet'));
  assert.ok(rowFn.includes('onLongPress'), 'RgRow takes an onLongPress prop');
  assert.ok(rowFn.includes('onLongPress={onLongPress || tip.show}'), 'the author handler wins over the tooltip long press');
  assert.ok(rowFn.includes('if (onPress || onLongPress || tip.show)'), 'a long press alone still makes the row a Pressable');
  const sectionFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgSection'),
    primitivesSrc.indexOf('export function RgCard'));
  assert.ok(sectionFn.includes('onLongPress'), 'RgSection takes an onLongPress prop');
  assert.ok(sectionFn.includes('onLongPress={onLongPress}'), 'RgSection passes the long press to its Pressable');
});

test('the slider reads local coordinates, never a window position (point 6)', () => {
  const sliderFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgSlider'),
    primitivesSrc.indexOf('export function RgProgressBar'));
  assert.ok(sliderFn.includes('e.nativeEvent.locationX'), 'the finger is read as locationX against the track');
  assert.ok(sliderFn.includes('e.nativeEvent.layout.width'), 'the track width comes from onLayout');
  assert.ok(!sliderFn.includes('measureInWindow?.('), 'the slider never measures a window origin');
  assert.ok(!sliderFn.includes('e.nativeEvent.pageX'), 'the slider never reads a page coordinate');
});

test('the calendar jump opens through the overlay slot, not inline in the page (point 5)', () => {
  const calFn = primitivesSrc.slice(
    primitivesSrc.indexOf('export function RgCalendar'),
    primitivesSrc.indexOf('function avatarInitials'));
  assert.ok(calFn.includes('useRgOverlay(jumpTree, jumping)'), 'the jump panel registers with the screen overlay slot');
  assert.ok(calFn.includes('overlayRootCenter'), 'the jump panel is a centred dialog over a backdrop');
  assert.ok(calFn.includes('styles.calendarGrid') || calFn.includes('calendarGrid'), 'the day grid still renders under the panel');
});
