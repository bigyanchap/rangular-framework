# Installing Rangular

This page takes you from nothing to your first Rangular app running on your phone.
It assumes no earlier knowledge of Rangular.

## You need

- A computer, Mac or Windows.
- A phone, iPhone or Android.
- The phone and the computer on the same Wi-Fi network.
- About 15 minutes.

## Step 1: Install Node

Rangular runs on Node.

1. Open a terminal. On a Mac, open the Terminal app. On Windows, open Windows Terminal or Command Prompt.
2. Check the Node version. Run: node -v
3. The version must be 22 or higher. Node 26 LTS is the best choice.
4. If Node is missing or too old, download Node 26 LTS from nodejs.org and install it.
5. Close the terminal and open it again. This step matters after a new Node install.
6. Check one more time. Run: node -v
7. Check that npm came with it. Run: npm -v
8. If npm shows no version, the Node install is not complete. Install Node again.

## Step 2: Install the Rangular CLI

Pick the one case that matches you.

**Case A: This is your first Rangular install.**

1. Run: npm install -g @rangular-framework/cli@latest
2. Go to Step 3.

**Case B: You installed Rangular before and you want the newest version.**

1. Run: npm install -g @rangular-framework/cli@latest
2. Go to Step 3.

**Case C: You installed Rangular before and you want a clean start.**

1. Remove the old install. Run: npm uninstall -g @rangular-framework/cli
2. If npm says the package is not installed, that is fine. Go to the next step.
3. Check that the removal worked. Run: npm list -g @rangular-framework/cli
4. The list must be empty.
5. Install fresh. Run: npm install -g @rangular-framework/cli@latest
6. Go to Step 3.

## Step 3: Check the install

1. Run: rangular --version
2. The answer is one version number.
3. The README of this project shows the current version near the top. Your number must match it.
4. If the terminal says the command is not found, close the terminal and open it again. Then run the check one more time.

## Step 4: Make your first app

1. Go to the folder where you keep your projects. On a Mac, an example is: cd ~/Projects. On Windows, an example is: cd C:\Projects.
2. Make the app. Run: rangular init my-first-app --app
3. Run: npm install
4. The init step creates the app, installs its packages, and aligns them. Wait until it ends. It prints the maintainer note and the steps to run when it is done.
5. Go into the app folder. Run: cd my-first-app
6. This step is not optional. The run command in the next step works only inside the app folder.

## Step 5: Run the app on your phone

1. If you do not have Expo Go on your phone, install it now. It is free in the App Store and in the Play Store. Use the latest version.
2. Start the app. Run: npx expo start
3. The terminal shows a QR code.
4. Scan the QR code with Expo Go. On an iPhone, the Camera app can scan it too.
5. Wait for the first load. The first load builds the app bundle and can take two or three minutes. This is normal.
6. If the building of app in expo go fails, it could be because of the firewall in your computer. Press Ctrl and C to stop and then, try running it using:
npx expo start --tunnel
7. If succeeded, the welcome page opens on your phone. You are up and running.
8. Tap Explore Examples to see the sample apps.
9. To stop the app, press Ctrl and C together in the terminal.

You can also open the my-first-app folder in an editor such as VS Code or Cursor to read the code. The code that describes the screens lives in the src folder.

## If the phone does not load the app

Expo Go can show the message "It is taking longer than it should". Work through these checks in order.

1. Wait once, for a full three minutes. A first load is slow.
2. Check that the phone and the computer are on the same Wi-Fi network. A phone on mobile data cannot reach the computer.
3. Look at the address in the terminal, under the QR code. It must be an address on your Wi-Fi network, the address of your computer. If it shows a different network, connect the computer to the same Wi-Fi as the phone.
4. Stop the app with Ctrl and C. Run npx expo start again. Scan the new QR code.
5. If the app still does not load, restart Expo Go on the phone and scan again.

## Making changes to your app

The app you created arrives already compiled: `init` wrote
`src/AppRoot.tsx` for you, which is why it could run straight away.
That file is the compiled form of your source, and it is not a file
you edit.

Your source is `src/app.component.ts`, its template
`src/app.component.html`, and everything they import. When you
change any of them, compile again:

```sh
rangular build
```

Run it inside the app folder. `rangular build` reads
`src/app.component.ts` and everything it imports, and writes the
compiled result to `src/AppRoot.tsx`. Expo then refreshes the app
on your phone with the new code.

Expo on its own does not recompile your source. The loop for every
change is: edit, build, look.

## Naming a project

The name is the argument of the create command. There is no
separate naming step and no prompt.

1. Give a bare name, like `rangular init my-habit-app --app`, and the
   project is created in a folder of that name where you stand.
   Or give an explicit path, like `rangular init ../my-habit-app --app`,
   and the project is created exactly there; the last part of the
   path becomes the name.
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

## Working from a clone (for framework development)

If you only want to build apps with Rangular, you do not need this
section: the npm route above is the way the framework is meant to
be used. Working from a clone of this repo is for developing the
framework itself, and the steps map one to one:

```sh
git clone https://github.com/bigyanchap/rangular-framework.git
cd rangular-framework
npm install
npm test
node dist/packages/cli/src/cli.js init my-app --app
cd apps/my-app
npx expo start
```

`npm test` builds the CLI into `dist/`, which is why the init
command above runs from there. Two things differ from the npm
route. A bare name lands in the checkout's `apps/` folder instead
of where you stand. And the app depends on the framework packages
by `file:` paths into the checkout instead of by version ranges
from npm, so the app always runs your local framework code. As on
the npm route, `init` installs the app's packages itself, and
components are recompiled with `rangular build` in the app folder
either way.

## What your app contains

The create command writes the app's whole dependency set into its
`package.json`; there is nothing else to install by hand.
Dependencies: `@rangular-framework/ui` and
`@rangular-framework/runtime` (version ranges from npm, or `file:`
paths on the clone route), `expo ~58.1.3`, `react 19.3.0`,
`react-native 0.88.2`, `react-native-svg 15.16.0`,
`react-native-safe-area-context ~5.11.1`,
`expo-image-picker ~58.0.10`, `expo-document-picker ~58.0.5`,
`expo-haptics ~58.0.8`, `expo-font ~58.0.12`,
`@react-native-masked-view/masked-view 0.3.2`,
`@react-native-async-storage/async-storage 2.2.0` and
`rxjs ^7.8.2`. Dev dependencies: `@babel/core ^7.25.2`,
`@types/react ~19.3.0`, `babel-preset-expo ~58.0.0` and
`typescript ~6.0.3`.

Both picker packages are required, not extras: the file picker in
`@rangular-framework/ui` names them in `require` calls, and Metro
resolves every such call when an app bundles, so an app missing
either one does not bundle at all. The same holds for
`react-native-svg` and `@react-native-masked-view/masked-view`,
which the UI package's components draw with directly. An app
assembled by hand around a copied `@rangular-framework/ui` must
add `react-native-svg`, the masked view package and both pickers
itself, for the same reason.

## Updating Rangular

When a new Rangular version comes out, update the CLI first,
then update your app. Do the parts in order. Skip a step if
it is already done.

### Update the CLI

1. Run: npm install -g @rangular-framework/cli@latest
2. Check the version. Run: rangular --version
3. The answer must show the new version number. The README
   of this project shows the current version near the top.
   Your number must match it.
4. If you use npx instead of a global install, write
   npx @rangular-framework/cli@latest in place of the word
   rangular in every step below.

### Update the app

1. Save your work first. Commit the app to git.
2. Open the app folder in a terminal.
3. Update the framework packages. Run:
   npm update @rangular-framework/ui @rangular-framework/runtime
4. The version ranges in package.json start with ^. The ^
   range allows new versions with the same first number.
   You do not edit package.json by hand. If the newest
   version has a new first number, the update in step 3
   does not bring it in, and step 5 installs it by name.
5. If step 3 does not move the version, run:
   npm install @rangular-framework/ui@latest @rangular-framework/runtime@latest
6. If your app was created before 1.2.0, add the packages
   that version made required. Run:
   npx expo install @react-native-masked-view/masked-view expo-font
7. The masked view package is required. The 1.2.0 interface
   imports it directly. Without it, the app does not bundle.
   Apps created with 1.2.0 or later already have both
   packages, so skip this step for them.
8. Align the app with Expo. Run: npx expo install --fix

### Rebuild and check

1. Rebuild the app with the new compiler. Run: rangular build
2. The command compiles src/app.component.ts into
   src/AppRoot.tsx. Do not edit AppRoot.tsx by hand.
3. Check the app. Run: rangular verify
4. Verify must pass. It must show no errors and no warnings.
5. Run the app. Run: npx expo start
6. Open the app on the phone. Check the main screens.

### New starter pieces

1. An update moves the framework packages only. New starter
   pieces do not flow into an old app. The 1.2.0 welcome page
   and the Cabin font are starter pieces.
2. To adopt a new starter piece, create a fresh app with the
   new CLI in a scratch folder.
3. Copy the piece from the fresh app into your app.
4. Rebuild. Run: rangular build
5. Check. Run: rangular verify

## Troubleshooting issues and fixes

A brand new computer rarely has problems. They appear on
a computer that already has a working life with Node, where
earlier projects have left their own installs, tools, and
settings behind. The common ones are below, starting with one
that lives in the Wi-Fi and has nothing to do with the computer
at all.

**The phone and the computer are on different Wi-Fi
broadcasts.** One router often broadcasts two networks, one at
2.4 GHz and one at 5 GHz, with names that differ only at the
end, such as home_2.4 and home_5. Expo loads the app over the
local network, so the laptop and the phone must be on the same
broadcast. On different broadcasts, both devices show a good
connection, yet the phone cannot reach the computer and the
app never loads. Check the Wi-Fi name on both devices and put
them on the same one. One broadcast can also keep its own
devices apart, the way a guest network does. If both devices
are already on the same broadcast and the app still does not
load, move both to the other broadcast and try again. When the
network cannot be changed, the tunnel in Step 5 goes around
the local network and loads the app through the internet
instead.

**The wrong Node version runs.** If node -v shows an unexpected
version, your computer may carry several Node.js installs, added
one project at a time, and the version managers those projects
brought with them. A per-folder version file, such as .nvmrc,
can also make the version change from one folder to the next.
Windows uses the first matching node.exe on PATH; check
with where.exe node. On macOS, use which -a node. If the first
path points to the wrong install, select the version you want with
your version manager, remove stale Node paths, then close and
reopen your terminal (and editor) before checking again with
node -v and node -p "process.execPath". Keep the old version until
the new one works.

**You are not on the latest version.** The README of this project
shows the current version near the top. The command
rangular --version shows the version installed on your computer.
If the two differ, your computer is running an older install. The
Updating Rangular section above gives the update steps.

**Version conflicts on your own laptop.** An earlier try can
leave a global Rangular install behind, and other projects leave
their own global tools and Node versions. More than one Rangular
can exist on one computer: a global npm install, copies fetched
by npx, and apps that carry their own framework packages in their
folders. Each app uses the packages in its own folder, so an
updated CLI does not change an existing app, and an old app does
not change the CLI. When a command behaves like an older version,
check which install the terminal resolves, as the Node item above
describes, and check the version written in the app folder's
package.json.

**Environment variables and PATH.** PATH decides which node, npm,
and rangular the terminal runs. Its entries are left behind by
old installers and by versions that were later uninstalled, and
two version managers can compete for the same shell, since each
one works by adjusting PATH. A change to PATH or to a version
manager takes effect in a new terminal, and an editor keeps the
environment it started with, so restart the editor too. If
rangular is not recognized after a successful install, the
terminal is usually older than the install: close it and open a
new one. If the command is still missing, check the global install
with npm list -g @rangular-framework/cli, or run the CLI without a
global install as npx @rangular-framework/cli@latest.
