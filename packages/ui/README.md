# @rangular-framework/ui

This package provides the Rangular Material design system that generated apps are built with.

- `src/tokens.ts`, pure TypeScript design tokens (spacing, radius, type
  scale, light/dark colour roles). Part of the repo build and unit tests.
- `src/icons.ts`, the curated icon set as SVG path data, the size scale
  and the default size. Part of the repo build and unit tests.
- `src/datetime.ts`, the date-time picker's value model: ISO parsing
  and composition, leap correct month lengths, wheel specifications
  for the date, time and datetime modes, and display formatting.
  Part of the repo build and unit tests.
- `src/mask.ts`, the input mask engine: a three character
  pattern language whose masked string is the control's value.
- `src/chart.ts`, the chart geometry engine: bar, line
  and pie shape models over label and value points, shared by the
  app and both preview renderers.
- `src/palette.ts`, the fixed data colour palette that
  charts and the colour picker share; data colours, not tokens.
- `src/primitives.tsx`, React Native primitives (`RgScreen`, `RgAppbar`,
  `RgCard`, `RgButton`, `RgText`, `RgList`, `RgRow`, `RgFab`, `RgSwitch`,
  `RgCheckbox`, `RgSwitcher`, `RgOption`, `RgRadioGroup`, `RgRadio`,
  `RgIcon`, `RgInput`, `RgOutlet`, `RgSheet`, `RgDialog`, `RgActions`,
  `RgSnackbar`, `RgDateTimePicker`, plus `RgTabs`, `RgAccordion`,
  `RgTable`, `RgMenu`, `RgSelect`, `RgStepper`, `RgTree`,
  `RgBottomNav`, `RgSkeleton`, `RgRating`, `RgOtp`, `RgFilePicker`,
  `RgColorPicker`, `RgEditor`, `RgCarousel`, `RgTimeline`,
  `RgCalendar`, `RgAvatar`, `RgAvatarGroup`, `RgEmptyState`,
  `RgChart`, `RgImage`, `RgLightbox`, `RgBreadcrumbs` and `RgCode`,
  and their declaration primitives. This is shipped source: it is
  bundled into generated apps and is intentionally excluded from
  this repo's TypeScript compiler build, because react-native types
  are not a dependency of this repository.
