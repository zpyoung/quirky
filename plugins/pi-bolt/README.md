# Pi-Bolt (`quirky.pi-bolt`)

Adds [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt), a compiled build of the Pi coding
agent, as a chat agent in Quirky. The plugin is a manifest and an icon. It has no worker and
no chat view of its own, so Pi-Bolt chats use Quirky's built-in view.

## Install Pi-Bolt first

The plugin doesn't include the program. Install it and sign in on each computer that will
run chats:

```sh
brew install opensec-git/tap/pi-bolt
pi-bolt   # then use /login
```

Versions 1.5.0 up to, but not including, 2.0.0 are supported.

## Add the plugin

Turn on the plugin system in Settings → Plugins, then link this folder with
`quirky plugin link plugins/pi-bolt`, or install a release of it. Choose **Review** on the
Pi-Bolt agent and allow it. On a server with no window, run
`quirky plugin approve quirky.pi-bolt` there instead.

**Pi-Bolt runs with full access.** It runs tools without asking first, and it shares your Pi
folder (`~/.pi/agent`): sign-ins, settings, extensions and sessions.

[Agent harnesses](../../docs/readme/plugin-sdk.md#agent-harnesses) explains approval, server
limits and where plugin agents are offered.

## Test the manifest

Extract the plugin SDK package into `sdk/`, then run these in a copy of this folder, because
a linked plugin can't contain `node_modules`:

```sh
npm ci --ignore-scripts
npm test
```
