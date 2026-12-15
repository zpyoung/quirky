# Screens (mock v1)

## Avatar connection (`avatar`)

Connect a provider, select its model and billing, and confirm what chat context to share.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | empty |  |
| state | loading |  |
| state | error |  |
| state | busy |  |
| state | update |  |
| element | Grouped connections (`provider`) | Select |
| element | Saved accounts, keys and sign-in (`auth`) | Button |
| element | Custom host URL (`endpoint`) | Input |
| element | Model catalog and exact ID (`model`) | Select |
| element | Billing and rates (`billing`) | MercurySpendControls |
| element | History and queued messages (`choice`) | Dialog |
| element | Activate connection (`apply`) | Button |
| element | Unattended work (`opt-in`) | Switch |
| element | No connection (`no-account`) | Button |
| element | Discovery (`loading`) | Label |
| element | Reauthorization (`error`) | Button |
| element | Wait until idle (`busy`) | Badge |
| element | Older gateway (`update`) | MercuryRuntimeSetting |

## Gaps

None.
