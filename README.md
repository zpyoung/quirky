# Quirky

Quirky is a desktop app for Apple silicon Macs. Run coding agents side by side, each in its own git
worktree, with everything tracked in one place.

Quirky is an independent app. It began as a copy of the open-source `stablyai/orca` codebase and
has been developed separately since. Nothing from that project merges in automatically, and Quirky
isn't affiliated with Lovecast Inc.

## Install

Download a build from [GitHub releases](https://github.com/zpyoung/quirky/releases).

SSH hosts can run macOS on Apple silicon or Linux on x64 or arm64.

To build from source on an Apple silicon Mac:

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

## Save files to local Artifacts

1. Open **Artifacts** in the Quirky desktop app. If the list is empty, click
   **Open artifacts folder**. If it already has entries, clear any search or filters and
   click an artifact's name to show it in Finder. If Finder opens inside an `.artifact`
   bundle, go up one level to the `artifacts` folder.
2. Copy your file directly into that folder, or select the `artifacts` folder itself in
   Finder and press Option-Command-C to copy its full path. Give that path to your agent
   on the same Mac and ask it to save the output there, for example as `report.md`.
   If the file was generated on a remote host, transfer it to your Mac first.
3. Click **Refresh** in Artifacts. Use a regular file with a supported extension such as
   `.md`, `.html`, `.pdf`, `.csv`, or `.png`. Files in ordinary subfolders aren't listed.

Use the folder opened by the profile you're working in, not a path from a different
profile or the current worktree. Saving here doesn't upload the file or create a hosted
link.

## Developer docs

- [AGENTS.md](AGENTS.md): instructions for agents and contributors, including where tests run
- [Developing an API 2 plugin](docs/readme/plugin-development.md)
- [Showing views in chat](docs/readme/chat-views.md): comparisons, choices and forms from an agent
- [Developing with local modules](docs/readme/local-modules.md)
- [Worktree storage maintenance](docs/readme/worktree-storage-maintenance.md)

## License

MIT. See [LICENSE](LICENSE).

Includes code from Orca by Lovecast Inc. (MIT).
