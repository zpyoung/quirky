# Screens (mock v1)

## Plugin main tab (`main-tab`)

Show a plugin's full-width view as a workspace tab next to terminals and editors, with Quirky-owned service status around it.

| Kind          | Name                                           | Notes                                                                         |
| ------------- | ---------------------------------------------- | ----------------------------------------------------------------------------- |
| state         | default                                        | default                                                                       |
| state         | starting                                       |                                                                               |
| state         | service-error                                  |                                                                               |
| state         | host-update                                    |                                                                               |
| skipped state | empty                                          | the tab body is the plugin's own HTML; an empty hub is the plugin's to render |
| element       | Plugin tab in the tab strip (`tab-chip`)       | TabGroupPanel tab                                                             |
| element       | Plugin HTML (sandboxed frame) (`plugin-frame`) | PluginPanel                                                                   |
| element       | Service status strip (`status-strip`)          | gap                                                                           |
| element       | Restart service (`restart-btn`)                | Button                                                                        |
| element       | Last stderr lines (`stderr-tail`)              | PluginLogs                                                                    |
| element       | Host too old placeholder (`host-placeholder`)  | gap                                                                           |

## Opening the tab (`open-entry`)

Where a user opens a plugin's main-area view: its activity-bar item and the command palette.

| Kind          | Name                                   | Notes                                                                  |
| ------------- | -------------------------------------- | ---------------------------------------------------------------------- |
| state         | default                                | default                                                                |
| skipped state | error                                  | opening only focuses or creates a tab; failures surface inside the tab |
| element       | Activity-bar item (`activity-item`)    | plugin-panel-activity-items                                            |
| element       | Command palette entry (`palette-item`) | Command                                                                |

## Consent dialog (`consent`)

Show the new per-feature capabilities, the resolved service command and the env names a plugin will receive.

| Kind    | Name                                                         | Notes                              |
| ------- | ------------------------------------------------------------ | ---------------------------------- |
| state   | default                                                      | default                            |
| state   | reconsent                                                    |                                    |
| element | Panels can run this plugin's commands (`cap-panel-commands`) | PluginConsentDialog capability row |
| element | Background service + resolved command (`cap-service`)        | PluginConsentDialog capability row |
| element | Env names and matched pattern (`cap-env`)                    | gap                                |
| element | Open tabs and external links (`cap-links`)                   | PluginConsentDialog capability row |
| element | Allow (`allow-btn`)                                          | Button                             |
| element | Keep disabled (`deny-btn`)                                   | Button                             |

## Plugin settings row (`plugin-settings`)

See service status, which env values resolved, override one with a secret, and restart.

| Kind    | Name                                         | Notes            |
| ------- | -------------------------------------------- | ---------------- |
| state   | default                                      | default          |
| state   | service-error                                |                  |
| element | Service status badge (`service-status`)      | Badge            |
| element | Env vars and their source (`env-list`)       | gap              |
| element | Override with a secret (`secret-override`)   | Input            |
| element | Restart service menu item (`restart-action`) | DropdownMenuItem |
| element | Service logs (`logs`)                        | PluginLogs       |

## Gaps

- Plugin main tab / Service status strip (`status-strip`)
- Plugin main tab / Host too old placeholder (`host-placeholder`)
- Consent dialog / Env names and matched pattern (`cap-env`)
- Plugin settings row / Env vars and their source (`env-list`)
