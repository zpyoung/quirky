# Quirky

Quirky is a macOS desktop app for running coding agents side by side, each in its own git
worktree, with everything tracked in one place.

Quirky is an independent app. It began as a copy of the open-source `stablyai/orca` codebase and
has been developed separately since. Nothing from that project merges in automatically, and Quirky
isn't affiliated with Lovecast Inc.

## Install

Download a build from [GitHub releases](https://github.com/zpyoung/quirky/releases).

To build from source (macOS only):

```sh
pnpm install
pnpm dev          # run in development
pnpm build:mac    # build a local app bundle
```

### Run a headless server

On an Apple silicon Mac, download `quirkyd-darwin-arm64.tar.gz` from the release and extract it.
Keep the extracted directory together. Node.js and Bun are not required on the server:

```sh
tar -xzf quirkyd-darwin-arm64.tar.gz
./quirkyd/quirkyd --json
```

The server listens on loopback by default. Use an SSH port forward for remote access, or pass
`--bind` with a reachable address instead. Pair using the link in the readiness output.
Set `QUIRKY_USER_DATA` to keep a server profile separate. The bundle includes `./quirkyd/bin/quirky`
for CLI calls against the server.

## Developer docs

- [AGENTS.md](AGENTS.md): instructions for agents and contributors, including where tests run
- [Worktree storage maintenance](docs/readme/worktree-storage-maintenance.md)

## License

MIT. See [LICENSE](LICENSE).

Includes code from Orca by Lovecast Inc. (MIT).
