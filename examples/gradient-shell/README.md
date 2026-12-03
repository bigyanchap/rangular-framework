# Recipe: Gradient Shell, a gradient app frame

**Intent**: One screen shows a gradient app frame together: a gradient app bar pinned above the scroll with a search pill projected into it, a gradient surface, a dawn gradient bleeding behind the whole page, a labelled section whose header carries a gradient bar and a count, and lesson rows with number tiles and bookmark actions whose filled and outline icons show the saved state.

**Source**

`gradient-shell.component.ts`:

```ts
import { Component } from '@angular/core';

@Component({
  selector: 'app-gradient-shell',
  templateUrl: './gradient-shell.component.html',
  styles: [`
    .dawn-title { color: #1f1f1f; }
    .dawn-sub { color: #3c4043; }
  `],
})
export class GradientShellComponent {
  q = '';
  savedFirst = true;
  savedSecond = false;
  drawerOpen = false;

  openNav() { this.drawerOpen = true; }
  closeNav() { this.drawerOpen = false; }
  toggleFirst() { this.savedFirst = !this.savedFirst; }
  toggleSecond() { this.savedSecond = !this.savedSecond; }
}
```

**Notes**

- `pin` lifts the bar out of the scroll: the screen draws it in its header slot, above the ScrollView, so the title and the search stay while the content scrolls.
- The search input is projected into the bar as a child; `variant="search"` draws the pill.
- A row's `avatarText` overrides the avatar circle's letter, and its `actionIcon` plus `(action)` give the row a trailing button beside its own press.
- A section with a `label` opens with a header row: a short gradient bar, the label, and an optional `meta` line at the right.
- The bookmark and bookmark-outline icons are the saved and unsaved states of the same action; the app binds the name, the icon carries the state.
- A `<gradient>` can carry its own stops: `from`, `via` and `to`, each a hex colour or a colour role name, replace the theme's brand stops stop by stop. A stop that is neither is a `GEN_GRADIENT_STOP` error. Text on a light gradient needs its own colours, so the light band styles its title and line in dark ink.
- `bleed` on a `<gradient>` moves its fill out of the scroll and behind the whole screen: the wash covers the page edge to edge, top to bottom and left to right, safe areas included, and the gradient's children render in place, floating on the wash. Keep the page's content inside the bleeding gradient, as this example does with its title block, or below it in the same screen. With no screen above it, a bleeding gradient keeps its rounded surface. One bleed owns a screen's backdrop: if two gradients bleed, the last one registered paints the page.
