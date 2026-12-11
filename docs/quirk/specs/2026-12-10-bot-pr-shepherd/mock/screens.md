# PR Shepherd mock: screen inventory

Mock: [mock.html](mock.html), version 1, signed off 2026-12-10. It is the visual target; implementation rebuilds it with Quirky's components and never lifts mock code.

## Bot settings (`bot-settings`)

Purpose: a bot's settings, with the new Channels group and the pending SOUL.md change.

States: `default`, `soul-pending`.

| Pin | Element | Repo component |
|---|---|---|
| `channels` | Channels group (Home, Avatar, Timers, Pull requests) | `Switch` (`src/renderer/src/components/ui/switch.tsx`) |
| `pr-channel` | Pull requests channel toggle with its one-line explanation | `Switch` |
| `soul` | Soul text | existing `<pre>` block in `BotSettingsView.tsx` |
| `soul-path` | "Edit in …/SOUL.md" hint | none; plain text |
| `soul-change` | Pending SOUL.md change card with line diff | existing app diff viewer (owner decision; candidates under `src/renderer/src/components/pull-request-page/files/`) |
| `apply` | Apply change | `Button` |
| `discard` | Discard | `Button` |

## Shepherd item for a PR (`pr-item`)

Purpose: one Shepherd item per PR, showing PR events, owner reads, nudges, the READY handshake and the merge.

States: `default` (ready, nudging), `held-user-active`, `needs-you`, `merge-handshake`, `draft-watching`.

| Pin | Element | Repo component |
|---|---|---|
| `item-status` | Item status line | existing item status in `BotItemView.tsx` |
| `event-header` | Quirky PR event line | existing item activity row |
| `owner-read` | Owner status and last reply line | existing item activity row |
| `nudge-line` | "Nudged the owner (1 of 3)" line | existing item activity row |
| `hold-line` | Nudge held because you're active | existing item activity row |
| `ready-ask` | READY question line | existing item activity row |
| `ready-reply` | READY answer line | existing item activity row |
| `merge-line` | Merged-at-commit line | existing item activity row |

## Owning session chat (`owner-chat`)

Purpose: how a bot's nudge and READY question appear in the owner's chat.

States: `default`.

| Pin | Element | Repo component |
|---|---|---|
| `nudge-msg` | Message headed "From your bot Shepherd:" | existing chat user-turn rendering (as avatar messages today) |
| `ready-msg` | READY question message | same |
| `ready-answer` | Agent's READY reply | existing assistant message |
