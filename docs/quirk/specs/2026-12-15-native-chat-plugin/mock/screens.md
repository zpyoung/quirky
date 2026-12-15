# Screens (mock v1)

## Chat tab (`chat`)

Continue a paired conversation, recover drafts and see the outcome of an update.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | empty |  |
| state | loading |  |
| state | error |  |
| state | disabled |  |
| state | rollback |  |
| state | missing-file |  |
| element | Chat identity (`chat-title`) | ChatHeader |
| element | Conversation (`history`) | ChatView |
| element | Owner decision (`approval`) | SecuritySurface |
| element | Restored composer (`draft`) | ChatSessionComposer |
| element | Start a chat (`new`) | Composer |
| element | Host connection (`connect`) | Badge |
| element | Recovery (`failed`) | PluginMainTab |
| element | Disabled view (`stopped`) | PluginMainTab |
| element | Previous version (`rollback`) | Badge |
| element | Missing file (`attachment`) | ComposerAttachmentTray |

## Avatar sidebar (`avatar`)

Queue an Avatar follow-up or reach Avatar controls while Chat is off.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | empty |  |
| state | loading |  |
| state | error |  |
| state | disabled |  |
| element | Avatar status (`avatar-title`) | AvatarPaneHeader |
| element | Next message context (`context`) | AvatarContextChip |
| element | Queue follow-up (`queue`) | ChatSessionComposer |
| element | No activity (`intro`) | AvatarEmptyState |
| element | Loading thread (`opening`) | Badge |
| element | Avatar unavailable (`down`) | AvatarDownBanner |
| element | Avatar actions without Chat (`controls`) | AvatarPane |

## Chat in Plugins (`plugins`)

Disable, recover or update the verified desktop plugin.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | loading |  |
| state | error |  |
| skipped state | empty | The official release ships with Quirky. |
| element | Installed Chat release (`release`) | PluginSettingsRow |
| element | Update check (`checking`) | Badge |
| element | Window recovery (`recover`) | PluginRollbackDialog |

## New Chat (`launch`)

Recover Chat or explicitly start a different terminal session.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | loading |  |
| state | error |  |
| skipped state | empty | A launch always has a selected workspace. |
| element | Launch choice (`launch-actions`) | DialogContent |
| element | Checking the host (`starting`) | Badge |
| element | Incompatible host (`unsupported`) | DialogContent |

## Gaps

None.
