# Installation and your first app

The Rangular framework is installed and used the Angular way: install
the CLI once, create an app with one command, then run it and watch
it run. In Angular the app runs in a browser; here it runs in Expo
Go on your phone, which plays the browser's role. The packages are
live on npm, so the whole journey below runs on a new computer with
nothing Rangular on it.

## The journey

### 0. Prerequisite

Node.js 20 or newer from nodejs.org (the LTS line), which includes
npm. Also install Expo Go on your phone from its app store.

### 1. Install the CLI

```sh
npm install -g @rangular-framework/cli
```

This puts two commands on your machine, in every folder: `rangular`,
the everyday form, and `rangular-framework`, the long form. Both run
the same tool.

### 2. Create the app

```sh
rangular init my-habit-app --app
```

One command creates the project folder and writes the app. The
starter inside is a small working app: a welcome page and a
samples page with three sample pages (a todo list, a smart home
panel and an alarm), in `src/app.component.ts` with its template
in `src/app.component.html`, already compiled to `src/AppRoot.tsx`
and ready to run. Creating does not install the app's
dependencies; that is the separate step 4, stated plainly so the
order never surprises anyone.

### 3. Go into the app

```sh
cd my-habit-app
```

### 4. Install the app's dependencies

```sh
npm install
```

### 5. Compile

```sh
rangular build
```

The starter arrives compiled, so this first run proves the loop:
`rangular build` reads `src/app.component.ts` and everything it imports,
and writes one React Native file, `src/AppRoot.tsx`. From here on,
this is the step that turns every edit into app code.

### 6. Run it

```sh
npx expo start
```

Expo prints a QR code in the terminal. Scan it with Expo Go and
the starter app is on your phone.

### 7. Make the first edit

Open `src/app.component.html`, change the greeting, save, run
`rangular build` again, and the phone refreshes. Expo alone does not
recompile Angular source; `rangular build` is the compile step, and the
loop is edit, build, look. That is the whole loop: write Angular,
run native.

## Naming a project

The name is the argument of the create command. There is no
separate naming step and no prompt.

1. Give a bare name, like `rangular init my-habit-app --app`, and the
   project is created in a folder of that name where you stand.
   (Inside a checkout of the framework repo, a bare name lands in
   the checkout's `apps/` folder instead.) Or give an explicit
   path, like `rangular init ../my-habit-app --app`, and the project is
   created exactly there; the last part of the path becomes the
   name.
2. A bare name may use letters, digits, dot, underscore and hyphen.
   No spaces, no slashes, and `.` or `..` are refused. Breaking the
   rule stops with an error (`CLI_INIT_UNSAFE`) that shows the fix.
3. The target folder must be new or empty. If it already has files,
   the command refuses (`CLI_INIT_NOT_EMPTY`) rather than
   overwriting anything.
4. From the one name, everything else is derived: the folder name
   as typed; the package name in `package.json`, a cleaned version
   of the folder name; and the app name, slug and URL scheme in
   `app.json`, all set to that cleaned name. The slug is the app's
   identity in Expo, and the scheme is how links open it, for
   example `my-habit-app://`.
5. The cleaning rule: lowercase the name, turn any run of
   characters outside letters, digits, dot, underscore and hyphen
   into a single hyphen, and strip leading dots and hyphens. A
   folder called `My_Habit App` becomes the package name
   `my-habit-app`. If cleaning leaves nothing, the fallback is
   `rangular-app`.
6. Because `app.json` carries the cleaned name, the name under the
   app icon on the phone is the cleaned form too. To change it,
   edit `name` in `app.json`.
7. Renaming later is manual and simple: rename the folder, then
   change `name` in `package.json` and `name`, `slug` and `scheme`
   in `app.json` to match. Nothing in the generated code carries
   the project name, so no recompile is needed for a rename.

## The clone route

The npm route above is the way the framework is meant to be used.
Working from a clone of this repo is for developing the framework
itself, and the steps map one to one:

```sh
git clone https://github.com/bigyanchap/rangular-framework.git
cd rangular-framework
npm install
npm test
node dist/packages/cli/src/cli.js init my-app --app
cd apps/my-app
npm install
npx expo start
```

The clone form differs only in the command prefix and the landing
folder: a bare name lands in the checkout's `apps/` folder, and the
app depends on the framework packages by `file:` paths into the
checkout instead of by version ranges from npm. Components are
recompiled with `rangular build` in the app folder either way, as the
created app's own README spells out.

## What the created app carries

The create command writes the app's whole dependency set into its
`package.json`; there is nothing else to install by hand.
Dependencies: `@rangular-framework/ui` and
`@rangular-framework/runtime` (version ranges from npm, or `file:`
paths in the clone route), `expo ~58.0.0`, `react 19.3.0`,
`react-native 0.88.1`, `react-native-svg 15.16.0`,
`react-native-safe-area-context ~5.6.0`,
`expo-image-picker ~58.0.10`, `expo-document-picker ~58.0.5`,
`expo-haptics ~58.0.8` and `rxjs ^7.8.2`. Dev dependencies:
`@babel/core`, `babel-preset-expo ~58.0.0` and
`typescript ~5.9.2`. Both picker packages are required, not
extras: the file picker in `@rangular-framework/ui` names them in
`require` calls, and Metro resolves every such call when an app
bundles, so an app missing either one does not bundle at all. An
app assembled by hand around a copied `@rangular-framework/ui`
must add `react-native-svg` and both pickers itself, for the same
reason.

The written `package.json` also carries an `overrides` block
pinning `@expo/cli` and `@expo/metro-config`. Expo's 58.0.x patch
family currently resolves fresh to a pair that cannot run
together, and the pins hold the combination the tutorial app runs
on, proven by a fresh scaffold, install and bundle. Leave the
block in place; it comes out when a later Expo patch family
resolves consistently again.
