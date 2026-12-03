# Recipe: Icons, the Material Symbols set

**Intent**: A screen that shows the whole Rangular icon set with a name label under each icon, plus a short usage strip: icons sitting in lines of content, in the sizes and theme colours a real screen uses.

**Source**

`icons.component.ts`:

```ts
import { Component } from '@angular/core';

@Component({
  selector: 'app-icons',
  templateUrl: './icons.component.html',
  styles: [`
    .icon-cell { align-items: center; gap: 4px; padding: 8px; }
    .icon-line { flex-direction: row; align-items: center; gap: 12px; padding: 8px; }
  `],
})
export class IconsComponent {
  names = ['alarm', 'arrow-down', 'arrow-left', 'arrow-right', 'arrow-up', 'bell', 'bookmark', 'bookmark-outline', 'calendar', 'camera', 'chart', 'chat', 'check', 'check-circle', 'chevron-down', 'chevron-left', 'chevron-right', 'chevron-up', 'close', 'code', 'copy', 'dark-mode', 'delete', 'download', 'edit', 'error', 'file', 'filter', 'folder', 'group', 'heart', 'heart-outline', 'help', 'history', 'home', 'image', 'info', 'language', 'link', 'location', 'lock', 'login', 'logo', 'logout', 'mail', 'menu', 'mic', 'minus', 'more-horiz', 'more-vert', 'pause', 'person', 'play', 'plus', 'print', 'redo', 'refresh', 'save', 'schedule', 'school', 'search', 'send', 'settings', 'share', 'sort', 'star', 'star-outline', 'sun', 'thumb-up', 'timer', 'tune', 'undo', 'upload', 'visibility', 'visibility-off', 'volume', 'warning', 'wifi', 'work'];
}
```

`icons.component.html`:

```html
<screen>
  <appbar title="Icons"></appbar>

  <label>The set</label>
  <div class="icon-cell" *ngFor="let name of names">
    <icon [name]="name"></icon>
    <span>{{ name }}</span>
  </div>

  <label>In use</label>
  <div class="icon-line">
    <icon name="bell" color="primary"></icon>
    <p>Notifications</p>
  </div>
  <div class="icon-line">
    <icon name="search" size="20"></icon>
    <p>Search your library</p>
  </div>
  <div class="icon-line">
    <icon name="heart" size="28" color="error"></icon>
    <p>Favourites</p>
  </div>
  <div class="icon-line">
    <icon name="sun"></icon>
    <p>Good morning</p>
  </div>
</screen>
```

**What it compiles to**

Key lines of the generated `icons.component.tsx`:

```tsx
import { RgAppbar, RgIcon, RgScreen } from '@rangular-framework/ui';

{names.map((name, index) => (
  <View key={name?.id ?? index} style={styles.iconCell}>
    <RgIcon name={name} />
    <Text>{name}</Text>
  </View>
))}

<RgIcon name="bell" color="primary" />
<RgIcon name="search" size={20} />
<RgIcon name="heart" size={28} color="error" />
<RgIcon name="sun" />
```

`RgIcon` draws the icon's SVG path data (stored in `packages/ui/src/icons.ts`, 24 by 24 viewBox) with react-native-svg, filled with a theme colour. The dev preview draws the exact same path data as inline SVG, so the preview and the app show the identical drawing. The appbar menu and the checkbox tick are drawn by the same set now: the appbar uses the `menu` icon and a ticked checkbox uses the `check` icon, instead of the font characters they used before.

**Rules used**

- **The set is fixed and listed.** The drawings are Google Material Symbols in one fixed hand, the rounded style, filled, at weight 400 (the icon standard, set 2026-11-21; before that the set held 31 drawings from the frozen Material Icons set). Two rules hold it: never substitute a near glyph for the right word, and never hand-draw a shape; if a glyph is missing, add the official Symbols drawing in the same hand. The valid names are: alarm, arrow-down, arrow-left, arrow-right, arrow-up, bell, bookmark, bookmark-outline, calendar, camera, chart, chat, check, check-circle, chevron-down, chevron-left, chevron-right, chevron-up, close, code, copy, dark-mode, delete, download, edit, error, file, filter, folder, group, heart, heart-outline, help, history, home, image, info, language, link, location, lock, login, logo, logout, mail, menu, mic, minus, more-horiz, more-vert, pause, person, play, plus, print, redo, refresh, save, schedule, school, search, send, settings, share, sort, star, star-outline, sun, thumb-up, timer, tune, undo, upload, visibility, visibility-off, volume, warning, wifi, work. The same list is generated into catalog.md under Icons, from the same file the compiler validates against, so the docs cannot drift from the code.
- **Three props only.** `name` (a static attribute, or `[name]` bound to a field), `size` (20, 24 or 28, default 24), and `color` (the name of a theme colour role such as `primary`, `error` or `textMuted`; with no color, the icon takes the theme text colour, the onSurface role). `[size]` and `[color]` bindings work too.
- **Unknown names are compile errors, not blank spaces.** A static name outside the set is a `GEN_ICON_UNKNOWN` error. Its fix line points at the Icons list in catalog.md, and the JSON form of the diagnostic carries the whole valid list in a `validIcons` field, so an AI or a tool can pick a valid name without parsing prose. A missing name is a `GEN_ICON_NAME` error. A `[name]` binding is not checked, its value is only known when the app runs, and an unmatched value at runtime draws nothing.
- **One brand mark.** `logo` is not a glyph: it is the framework's own Split Shield, drawn in its own colours (the `color` attribute does not recolour it), and any size passes through unsnapped, because a brand mark is a picture, sized like an image. It sits in the same name list so validation, the catalog and both preview layers treat it as one set.
- **Sizes snap like styles do.** A size off the scale (20, 24, 28) earns a `GEN_ICON_SIZE` warning and the generated code uses the nearest on-scale size, ties going to the lower value, the same rule the style translator applies. A size that is not a number at all falls back to the default 24, also with the warning.
- **App side requirement.** `RgIcon` renders through react-native-svg. That library ships inside Expo Go and is a standard part of Expo and React Native projects, so a generated app needs nothing unusual, but it is a real dependency of the generated app and it is named here so nobody is surprised by it.
- **Icons are static.** An icon has no events and no state. Put it next to text in a row (a `div` with `flex-direction: row`, as in the usage strip) rather than inside a button: a button's children render as one text label today, so an icon inside a button would not draw as an icon. A tappable icon row is a row with a `(click)` handler.
- **A tappable icon is an `<icon-button>`.** It takes the same `name`, `size` and `color`, carries a 48 square touch target, and accepts `(click)` and `routerLink`. It is the right block for one clear symbol sized action, Back above all: `<icon-button name="chevron-left" routerLink="/home"></icon-button>`. An unknown static name is the same `GEN_ICON_UNKNOWN` error. If the action needs words, use a `<button>`; if it does nothing when tapped, draw neither.
- **Preview note.** The preview does not paint component class styles in its own stylesheet; that is a preview limit. So in the preview the set cells stack in a simple column. The drawings, sizes and colours are the real ones in both.

**Common mistakes**

- **Inventing a name.** `<icon name="rocket">` does not draw a rocket, it fails the build with `GEN_ICON_UNKNOWN`. If the icon is not in the set, the name is wrong.
- **Expecting project icons.** There is no way to register your own path data yet. Custom project icons are planned as a register-your-own path set; the curated set is the whole set for now.
- **Reaching for a font character.** Characters like a drawn tick or a hamburger glyph depend on the device font and are exactly what the icon set replaced. If a shape exists in the set, use `<icon>`.
- **Free sizes.** `size="22"` compiles, but with a warning, and the app draws 20. Stay on the scale: 20, 24, 28.
