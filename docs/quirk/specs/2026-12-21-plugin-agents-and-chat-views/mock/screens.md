# Screens (mock v1)

## Allow the agent (`agent-consent`)

Approve the exact program a plugin wants to run as an agent.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | command-changed |  |
| state | error |  |
| skipped state | empty | the dialog only opens for a plugin that declares an agent |
| skipped state | loading | unchanged: the button shows the existing spinner while the decision saves |
| element | Exact command (`agent-command`) | PluginConsentDialog row |
| element | Full access warning (`agent-access`) | PluginConsentDialog warning |
| element | Other permissions (`agent-other`) | PluginConsentDialog row |
| element | Allow agent (`agent-allow`) | Button |
| element | Keep disabled (`agent-deny`) | Button |

## Allow the chat view (`view-consent`)

Approve plugin code that runs inside the Quirky window, separately from the agent.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | error |  |
| skipped state | empty | the dialog only opens for a plugin that ships a view |
| skipped state | loading | unchanged: the button shows the existing spinner |
| element | Runs as Quirky app code (`view-warning`) | PluginConsentDialog warning |
| element | What the view draws (`view-scope`) | PluginConsentDialog row |
| element | Acknowledgement (`view-ack`) | Checkbox |
| element | Allow view (`view-allow`) | Button |
| element | Use built-in view (`view-skip`) | Button |

## Choose the agent (`new-chat`)

Start a chat with Pi-Bolt, or see why this host can't run it.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | loading |  |
| state | empty |  |
| state | not-installed |  |
| state | wrong-version |  |
| state | remote-host |  |
| skipped state | error | not-installed and wrong-version are this screen's errors |
| element | Agent list (`harness-list`) | HarnessSection |
| element | Pi-Bolt row (`pibolt-row`) | HarnessSection row |
| element | Plugin tag (`plugin-tag`) | Badge |
| element | Model list (`model-list`) | HarnessSection |
| element | Host (`host-chip`) | Select |
| element | Install command (`install-help`) | gap |

## Pi-Bolt in the built-in view (`builtin-chat`)

The first milestone, and where a chat lands when the plugin's view or the plugin itself is unavailable.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | working |  |
| state | empty |  |
| state | loading |  |
| state | view-failed |  |
| state | plugin-off |  |
| state | error |  |
| element | Chat header (`chat-header`) | ChatHeader |
| element | Timeline (`timeline`) | ChatTurnList |
| element | Composer (`composer`) | Composer |
| element | View failed notice (`view-failed-notice`) | ChatRollbackNotice |
| element | Plugin off bar (`plugin-off-bar`) | ChatSlotStatusSurface |
| element | Turn Pi-Bolt started (`background-turn`) | gap |

## Pi-Bolt's own view (`pibolt-chat`)

The starter view cloned from Chat, with one visible change: a live extension status strip.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | empty |  |
| state | loading |  |
| skipped state | error | a failed view switches to the built-in view: see Pi-Bolt in the built-in view, view-failed |
| element | Header with view name (`chat-header`) | ChatHeader |
| element | Timeline (`timeline`) | ChatTurnList |
| element | Extension status strip (`extension-strip`) | gap |
| element | Composer (`composer`) | Composer |
| element | View menu (`view-menu`) | DropdownMenu |

## Choose a view per agent (`view-settings`)

Pick which chat view draws each agent's chats.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | empty |  |
| state | error |  |
| skipped state | loading | installed plugins are already known when Settings opens |
| element | Agent rows (`view-rows`) | SettingsRow |
| element | Pi-Bolt view (`pibolt-view-select`) | Select |
| element | Desktop only note (`view-note`) | SettingsRow description |
| element | Avatar note (`avatar-note`) | SettingsRow description |

## Phone (`phone`)

Read, answer and start Pi-Bolt chats in the phone's own chat.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | new-chat |  |
| state | old-client |  |
| skipped state | empty | unchanged from the phone's chat today |
| skipped state | loading | unchanged from the phone's chat today |
| skipped state | error | unchanged from the phone's chat today |
| element | Chat (`phone-chat`) | MobileNativeChatPageList |
| element | Question card (`phone-approval`) | MobileNativeChatPromptCard |
| element | Composer (`phone-composer`) | MobileNativeChatComposer |
| element | Agent list (`phone-agents`) | MobileNewChatComposer |
| element | Update notice (`phone-update`) | MobileNativeChatNoticeRow |

## Gaps

- Choose the agent / Install command (`install-help`)
- Pi-Bolt in the built-in view / Turn Pi-Bolt started (`background-turn`)
- Pi-Bolt's own view / Extension status strip (`extension-strip`)
