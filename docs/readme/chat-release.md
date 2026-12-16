# Chat releases

A Chat release is a signed bundle of the Chat view that the desktop app can load in place of the Chat it shipped with. Use this page to build and sign one, publish it, and recover when one fails. For catalog plugins, see [plugin development](plugin-development.md).

## What a release is and what the signature means

A release is one `.qcr` file holding a manifest, a signature and two files, `chat.mjs` and `chat.css`. The signature covers the manifest, which lists the SHA-256 and size of each file. A release is trusted application code: it runs in the main window with the same access as the rest of the app.

The signature proves who built the release. It is provenance, not isolation. Only sign releases you would be willing to ship in the app itself.

Verification happens before anything is written to disk. An envelope is rejected when it is malformed, signed by no trusted key, has a file that does not match its hash, is larger than 32 MiB, or declares a contract version other than `1`. The app re-hashes a stored release before it serves or activates it.

## Build and sign a release

Generate an Ed25519 key once and keep the private key outside the repo.

```sh
openssl genpkey -algorithm ED25519 -out ~/keys/chat-release-private.pem
openssl pkey -in ~/keys/chat-release-private.pem -pubout -out ~/keys/chat-release-public.pem
```

Build from the repo root.

```sh
node config/scripts/build-chat-release.mjs --out <dir> --signing-key <private-key.pem> \
  [--version <semver>] [--entry <path>]
```

- `--out` and `--signing-key` are required. The key must be an Ed25519 PKCS8 PEM.
- `--version` defaults to the version bundled in the app (`CHAT_BUNDLED_RELEASE_VERSION`).
- `--entry` defaults to `src/renderer/src/components/chat/chat-view-entry.tsx`. Tests use it to build from fixtures.
- The script writes `<dir>/quirky-chat-<version>.qcr` and prints the release id. It fails unless the build emits exactly `chat.mjs` and `chat.css`.

## Provision a production key

Production builds ship no trusted key today, so a packaged app rejects every release as `untrusted-signature`. To trust a signer, add its public key to `OFFICIAL_CHAT_RELEASE_PUBLIC_KEYS` in `src/main/chat-plugin/chat-release-trust.ts` as an SPKI PEM string, then ship a new app build. Only Ed25519 keys are accepted.

For local testing, set `QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY` to the SPKI PEM text of a test key. It is honored only when the app is not packaged.

## Publish a feed

The app checks one feed when `QUIRKY_CHAT_RELEASE_FEED_URL` is set to an `https:` or `file:` URL. With no feed, `updateSource` is `none` and an update check changes nothing.

The feed is a JSON file:

```json
{ "latest": { "version": "1.1.0", "url": "quirky-chat-1.1.0.qcr" } }
```

- `url` points to the `.qcr` envelope and may be relative to the feed.
- An `https:` feed can only point to `https:` envelopes.
- The envelope is not downloaded when its version is already active, previous, a candidate or on trial.
- A verified release becomes a candidate. It does not become active until the renderer runs it as a trial and confirms it.

For one-off installs in an unpackaged build, `installFromFile(path)` on `window.api.chatRelease` installs a local `.qcr`. It throws `not-available` in a packaged app.

## When a release fails

A new release runs as a trial first. The renderer confirms it once the Chat view has loaded and every mounted Chat slot has settled. The release fails, and is never activated again without a user action, when:

- the trial is not confirmed within 60 seconds (`confirm-timeout`),
- the renderer process dies during the trial (`renderer-gone`),
- the window stays unresponsive for 10 seconds during the trial (`unresponsive`),
- the view fails to load, throws while rendering, or needs a host module this app lacks (`load-error`, `render-error`, `incompatible-host`),
- the active release no longer matches its stored hashes (`missing-files`),
- the app quit mid-trial (`interrupted`).

The main process handles crashes, hangs and interrupted trials without the renderer. After a failure the app falls back to the previous release, or to the bundled one, and reloads the window. The Chat row in Settings → Plugins then says the failed version didn't start cleanly and offers to reload with the restored one, or says the version needs a newer Quirky when the app lacks a host module it needs. It doesn't show the raw failure reason.

To recover by hand:

- **Roll back.** Use the Chat row in Settings → Plugins to return to the previous release or the bundled one at any time.
- **Force the bundled Chat for one launch.** Start the app with `QUIRKY_PLUGIN_RECOVERY=1`. Release state is left untouched, so the next launch without the flag uses the release as before.
- **Reset the store.** Releases live in `<userData>/chat-releases`. Failed release ids are kept in `state.json` there and are not retried.

## Compatibility

A release declares `contract: 1` in its manifest. The main process rejects any other value as `incompatible-contract`.

A release also lists the host modules it imports from the app, as `requires`: each module id maps to the sorted names it needs, or `*`. The renderer checks this list against the modules the running app exposes before it imports the release. If any are missing, the release fails with `incompatible-host` and is not loaded. Build a release from the same source revision as the app it targets, or from one that only uses modules older apps also expose.
