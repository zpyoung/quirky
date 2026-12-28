# Chat model picker

## Scope and glossary

Native and pi-bolt chat share a picker. An **engine** runs the chat. A **provider** supplies a model. A **route** identifies the engine, provider and exact model ID. A **preset** names a route and its effort, when supported. The picker uses the current host’s catalog. It does not configure accounts or sync presets between devices.

## Decisions Locked

- Show engine logos with full names on hover and keyboard focus. Keep unavailable engines collapsed with setup help below each name.
- Open on all providers for the active engine. Search that engine by provider, model name or ID. Respect the provider filter. Keep identical models together, repeating the provider on every row and in the composer. Show the ID on hover or focus.
- Put effort beside the model list. Offer only supported choices. Hide the provider column if the host supplies no provider data. On narrow screens move filters above the list.
- Browse a draft. Apply commits the combination. Cancel and Escape discard edits. Keep the one-message override where supported.
- Remember the last applied choice per engine and named presets on this device, separately for each host. Never substitute a provider.

## Scenarios

**Compare routes.** Before: OMP uses GPT-5.5 via OpenAI Codex. Search for GPT-5.5, select OpenRouter and choose Medium. After Cancel, Codex remains active. After Apply, the composer shows OMP, OpenRouter, GPT-5.5 and Medium.

**One turn.** Before: OMP is active. Choose pi-bolt and For next message. Only the next message uses pi-bolt. The chat then returns to OMP.

**Recall a choice.** Save the draft as Router, then apply another model. After restarting, Last used recalls the other model. Router restores the saved draft without applying it. Remove Router to delete just that preset.

**Missing choice.** If OpenRouter disappears from the catalog, recalling Router identifies the missing provider. The chat stays unchanged until the user explicitly chooses a valid replacement. The same rule applies to missing engines, models and effort levels.

## Screens

[Approved preview](mock/mock.html) · [Screen inventory](mock/screens.md)

- Default: the picker shows the active combination, search, last-used choices and presets as in version 2.
- Empty: a search with no matches suggests changing the query or provider.
- Loading: the picker names the loading engine and blocks stale selections.
- Error: expanding an unavailable engine reveals setup help without changing the chat.

## Industry Insights

External validation pending (offline mode). The OMP catalog distinguishes routes by provider-qualified IDs, not display names.

## Deferred Ideas

None.

## Status & amendments

Specification and mock v2 approved. [Technical contracts](tech.md) cover the multi-file composer change.
