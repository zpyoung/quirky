# Regenerate the desktop xterm patches

`config/patches/xterm-upstream.json` pins the upstream commit, published package versions, and build tools. Edit the source diff in `config/patches/xterm-src/`, not the bundled JavaScript or its source maps in `config/patches/`.

Run the generator in CI or on a development host that can build the pinned upstream packages. Keep the scratch checkout outside the Quirky repository so TypeScript cannot pick up Quirky's dependencies.

```sh
scratch=$(mktemp -d)
node config/scripts/regenerate-xterm-patches.mjs --write --work-dir="$scratch"
pnpm install --lockfile-only
node config/scripts/regenerate-xterm-patches.mjs --check --work-dir="$scratch"
```

Commit the source diff, generated package patch, and lockfile together. If the installed upstream TypeScript toolchain cannot be resolved, check the `@typescript/native-preview` version in the manifest against the upstream lockfile. Do not substitute a different `tsgo`, run upstream's development `setup` script over the production bundles, or drop the source maps: the renderer's IME tests read them.

The mobile app has a separate pnpm lockfile and its own patch subset in `mobile/patches/`. The desktop generator does not update either of them. When a fix affects both apps, verify both patched builds.
