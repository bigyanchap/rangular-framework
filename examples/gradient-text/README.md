# Recipe: Gradient Text, letters painted by a gradient

**Intent**: One screen shows gradient text in its forms: a heading in hex stops, a paragraph in a dark obsidian ramp, a heading in colour role stops, and a standalone gradient span, with one plain paragraph for contrast.

**Source**

`gradient-text.component.ts`:

```ts
import { Component } from '@angular/core';

@Component({
  selector: 'app-gradient-text',
  templateUrl: './gradient-text.component.html',
  styles: [`
    .note { color: #3c4043; }
  `],
})
export class GradientTextComponent {}
```

`gradient-text.component.html`:

```html
<screen>
  <appbar title="Gradient text"></appbar>
  <h1 text-gradient from="#a52a3a" via="#c0272d" to="#7e1220">Painted by a gradient</h1>
  <p text-gradient from="#4b4b55" via="#101014" to="#000000">Obsidian letters on a plain page: the text itself carries the colour, deepening from grey to black through the line.</p>
  <h2 text-gradient from="primary" via="accent" to="primary">Role stops work too</h2>
  <p class="note">The stops accept colour role names as well as hex colours, the same contract as a gradient surface.</p>
  <span text-gradient from="#0b57d0" via="#4285f4" to="#0b57d0">A gradient span stands on its own line.</span>
</screen>
```

**Notes**

- The `text-gradient` flag on a text element (h1, h2, h3, p, span, label) paints the letters with a gradient through its `from`, `via` and `to` stops, diagonal like the gradient surface. Each stop is a hex colour or a colour role name; an absent stop falls back to the theme's brand stop, stop by stop. The stops can be bound (`[from]="..."`) and resolve against the theme at runtime.
- In the app the text renders through a masked view: the gradient fill shows only where the glyphs are, and the text keeps its own wrapping, alignment and type step. In the preview the same element renders with a CSS gradient clipped to the text.
- The flag with no `from` and no `to` stop is a `GEN_TEXT_GRADIENT` error and the flag is dropped, so the text renders in its normal colour. Stops written without the flag are a `GEN_TEXT_GRADIENT` warning and the stops are dropped. A stop that is neither a hex colour nor a role name is a `GEN_GRADIENT_STOP` error, the same rule as a `<gradient>` surface.
- A gradient span stands on its own line: it compiles to the text primitive, a block, not to an inline span inside another text run. Keep gradient text on elements that hold a whole line or block of text.
- Gradient text ignores the element's `color` style for its fill (the gradient is the colour); the colour still applies to any plain text the element is swapped for when the flag is dropped by the error above.
