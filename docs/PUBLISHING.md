# Publishing to npm

The four packages have been publish-shaped since 0.2.0: each
builds its own dist, scoped packages carry `publishConfig` access
public, and the CLI declares typescript as its runtime
dependency. This document is the release runbook. It has been
used for every release since 1.0; publishing itself is done by
the maintainer.

## Prerequisites

- An npm account that is a member of the `rangular-framework`
  organization (the scope owner).
- `npm login` completed in the terminal that will publish.
- A clean tree: `npm test` passes 100% (the test script builds
  every package before running the suite, so the dist output the
  tarballs carry is always fresh; `prepack` also rebuilds).

## Publish

Publish all four at the same version, in this order (order does
not matter technically, since no package depends on another at
runtime except apps depending on ui and runtime; the order below
keeps the story readable):

    npm publish --workspace @rangular-framework/runtime
    npm publish --workspace @rangular-framework/ui
    npm publish --workspace @rangular-framework/compiler
    npm publish --workspace @rangular-framework/cli

The CLI package carries a small postinstall script
(`packages/cli/postinstall.js`) that prints one short note with
the maintainer's channels after a global install, and
`rangular init` prints the same note at the end of a scaffold.
npm hides install script output on current versions, so init is
where most developers see it. The script only prints: it reads
nothing and writes nothing. The text of both is pinned by
tests/publish.test.ts.

## Verify the publish

From a scratch directory, with nothing of the repo around:

    npm install -g @rangular-framework/cli
    rangular init my-app --app
    cd my-app
    npm install
    npx expo start

The scaffolded app must carry caret-range dependencies on the
framework packages (published mode), and `rangular build` must compile
its starter. Then remove the scratch app.

## Init-time alignment (since 1.2.0)

`rangular init --app` no longer stops at writing files: it runs
`npm install` in the new app and then `npx expo install --fix`,
aligning the app against Expo's own version table for its SDK,
the only self-updating source of that table. The scaffold's
pinned specs are the starting point, not the final word, so a
fresh app starts life aligned instead of drifting behind the
table until expo-doctor complains. Alignment never fails the
init: on any error (no network, an npm failure, an expo
failure) init prints that alignment was skipped and why, leaves
the app exactly as written with its pinned specs, and still
exits as a successful init. When alignment ran, the printed
steps say the app is installed and aligned and the remaining
step is `npx expo start`; when it was skipped, the steps stay
the classic install steps. The environment variable
`RANGULAR_SKIP_ALIGN` skips the step entirely: the framework's
test suite sets it so its init runs stay offline and assert the
pinned specs exactly, and it is the offline switch for anyone
scaffolding without a network. For the publish check above this
means the stranger app arrives already installed and aligned:
run `npx expo-doctor` in it expecting 20/20 before the
server-boot check, and treat the `npm install` line in the
steps as the idempotent no-op it now is.

The `npx expo start` step above is a gate, not a formality. Start
the dev server and confirm the app actually loads: scan the QR code
with Expo Go, or fetch the manifest the server answers with, and see
the app come up. `npx expo-doctor`, `rangular verify` and
`npx expo export` do not cover this: none of them boots the dev
server, so a scaffold that cannot start can pass all three. Version
1.1.1 shipped exactly that way (the scaffold missed `@types/react`,
which the dev server demands at start). A release is not verified
until the server has booted and served the app once.

## Versioning

All four packages share one version and release together. A
change to generated code or to the scaffold's dependency shape
is a breaking change for generated apps and takes at least a
minor bump while the version is 0.x.

## Every place the version lives (the bump checklist)

A version bump is not done until every spot below names the new
version. A stale version in a reader-facing file reads as the
current one to a stranger: version 0.1.2 survived in tutorial
files long after it stopped being true, and was found in a
package-lock.json on a test laptop. A guard test in
tests/publish.test.ts fails when the README or llms.txt does not
state the package version, or when either still carries 0.1.2.

Framework repo:

- The root package.json and all four packages/*/package.json.
- The root package-lock.json (run npm install after the bump;
  it rewrites the lock's version fields).
- catalog.json (regenerate the catalog after the bump; its
  version field follows the CLI package).
- README.md, near the top: the "Current version" line.
- llms.txt, in the opening paragraph: "Current version: X.Y.Z".
- RANGULAR_SYSTEM_DESIGN.md: the state line near the top and
  the closing line.

Tutorial repo (rangular-tutorial):

- vendor/rangular-ui/package.json and
  vendor/rangular-runtime/package.json, and the vendored source
  copies refreshed from the framework packages they mirror.
- The tutorial package-lock.json (run npm install after the
  vendor bump; it rewrites the recorded vendor versions).
- The home screen's drawer line naming the framework version
  (src/home.component.html).
- The tutorial README's line naming the framework version.

Dated stage-history records (the stage sections of the README,
the round headings in docs/AI_GUIDE.md, the FAQs) keep the
version that was current when they were written. They are
history, not statements of the current version, and stay as
written.
