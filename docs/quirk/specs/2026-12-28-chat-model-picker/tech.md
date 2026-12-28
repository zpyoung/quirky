# Chat picker contracts

The composer spans more than three source files. Keep existing remote protocols and the host catalog authoritative.

- `src/renderer/src/components/chat/composer/ModelChip.tsx` owns the popover, active summary, draft lifecycle and Apply. Keep mode and additional session controls separate. Use `use-composer-profile.tsx` for the active host and engine identity.
- `composer-types.ts` and `use-composer-harness-switch.ts` expose optional model catalog metadata alongside existing switch choices. Keep slash commands and remembered/default options working. Never infer effort support across engines.
- `RouteColumns.tsx` renders filtered, keyboard-accessible choices. `picker-route.ts` derives provider identity and search results from model IDs, without changing the wire value.
- `RouteShortcuts.tsx` persists exact route IDs and effort per execution host on this device. Recall stages a draft only. Validate against the live choices before applying.
- Cover duplicate provider routes, cancellation, missing choices, plugin setup and single-turn overrides in composer tests. Verify rendered states on CI only.
