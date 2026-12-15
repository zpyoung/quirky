# Choose a native Mercury provider for Avatar

## One active connection per Avatar

An Avatar owner can use a subscription, API account or local model without changing engines. Choose a connection in Avatar settings, select a model, review who will receive the conversation and confirm. Quirky authorizes each request and keeps provider credentials on the host. Mercury uses the model’s native protocol for streaming, reasoning and tool calls.

| Connect with | Choices                                                  |
| ------------ | -------------------------------------------------------- |
| API key      | Anthropic, OpenAI, OpenRouter, OpenCode Go, Command Code |
| Account      | ChatGPT/Codex, Nous Portal, MiniMax, Qwen, xAI           |
| Endpoint     | Local/custom, CLIProxyAPI                                |

All 12 choices must complete a turn and support streaming and client tools where the model supports them. Existing Anthropic profiles retain their model, key, consent, limits and conversations. This changes neither Bot settings nor the separate Claude engine. A host without the new signed gateway keeps its existing Anthropic behavior and explains the update required for other choices.

## Decisions Locked

### Connecting

- Group providers by sign-in method. Offer matching accounts on the host first, but use one only after an explicit choice. Allow a new sign-in, using the Qwen CLI for Qwen.
- Remember each connection separately until disconnected. Never send a saved key to a different provider or URL.
- Only the computer running Avatar can add or change custom URLs. Connected clients can see readiness and use the configured Avatar without receiving credentials.
- Discover models for the selected connection. Accept an exact ID when the protocol and billing arrangement are known, even if a catalog omits it.
- Reuse Mercury’s native protocols and session checks. Require a reviewed, signed and qualified gateway update rather than translating all conversations through Anthropic Messages.

### Spending

- **Connections without per-token pricing have no dollar limits.** Neither shared, profile nor per-turn caps apply. Keep saved limits and earlier usage for when they apply again. Provider quotas still apply.
- Ask how a custom endpoint bills when connecting or changing its URL.
- For token billing, ask for missing rates only when an applicable limit exists. Enforce limits against estimates, including retries and delegated work. Never treat a missing rate as zero or as proof of a subscription.
- Keep pause, consent, host permissions and unattended opt-in independent of pricing. Unattended token-billed work still requires a spending limit.

### Switching and recovery

- Wait for active and already admitted work to finish. Ask before sharing existing history with a different provider, account or endpoint. Default to a fresh chat and keep the old chat readable.
- Hold unsent queued messages for the owner to review. Neither a restart nor a provider switch authorizes resending them.
- Stop on exhausted quota. Never fall back to another connection. If login renewal fails, reconnect and retry manually.

## Behavior and scenarios

1. **Switch to a subscription**
   - **Given** an active turn and a queued message, **when** the owner selects another connection, **then** wait until idle, hold the queued message and share history only by explicit choice.
   - **Data before:** **Avatar** uses Anthropic. **Chat** has a running turn and a queued question.
   - **Walkthrough:**
     1. The owner selects a saved ChatGPT account. The turn finishes on Anthropic.
     2. The owner confirms a fresh chat and opts into unattended work.
   - **Data after:** **Avatar** uses ChatGPT without a dollar cap. **Chat** remains readable. The queued question awaits review. The Anthropic key and limits remain saved.

2. **Set a limit when rates are missing**
   - **Given** a token-billed model without a published rate, **when** a limit becomes applicable, **then** require rates before sending another call.
   - **Data before:** **Connection** has no rates or applicable limit. A manual turn can run with cost shown as unknown.
   - **Walkthrough:**
     1. The owner sets a shared daily limit. Avatar asks for rates and holds new calls.
     2. The owner supplies the model’s rates. Avatar checks the next call against the remaining allowance.
   - **Data after:** **Connection** uses the supplied rates for estimates. A call that could exceed the limit is refused before transmission.

3. **Use a local model**
   - **Given** a saved shared spending limit, **when** the owner declares a local endpoint has no per-token pricing, **then** permit authorized work without applying that limit.
   - **Billing states:** A local model shows “No per-token pricing” even if another profile exhausted the shared limit. A change to the endpoint URL requires a new billing declaration and does not carry the previous key.

4. **Lose access**
   - **Given** a connected account, **when** renewal fails or quota runs out, **then** show the affected account and stop without redirecting the prompt.
   - **Recovery states:** After reconnecting, the owner must retry the message. For a quota refusal, show the reset time if the provider supplied one.

## Screens

[Approved mock v1](mock/mock.html) and [screen inventory](mock/screens.md). The mock illustrates the daily limit; existing weekly, monthly, shared and per-turn controls remain available for token billing.

| Avatar connection state | Acceptance                                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default                 | Grouped picker, saved identity, model and applicable billing controls match the selected connection. Review names the destination before switching. |
| Empty                   | Offer sign-in without silently using another account.                                                                                               |
| Loading                 | Identify which provider is discovering models.                                                                                                      |
| Error                   | Explain how to reconnect and retry manually.                                                                                                        |
| Busy                    | Explain why the active connection stays in place and what happens to queued messages.                                                               |
| Update                  | Keep Anthropic usable and identify the required gateway update.                                                                                     |

## Industry Insights

Mercury’s [presets](https://github.com/zpyoung/mercury-hermes-rust-rewrite/blob/5c61908b4130405909786b1bfe79191d37ebf374/crates/desktop/src/models.rs#L59-L93) and [inference accounts](https://github.com/zpyoung/mercury-hermes-rust-rewrite/blob/5c61908b4130405909786b1bfe79191d37ebf374/crates/engine/src/inference.rs#L165-L174) define the usable choices. The [managed gateway](https://github.com/zpyoung/mercury-hermes-rust-rewrite/blob/5c61908b4130405909786b1bfe79191d37ebf374/crates/engine/src/spend_grant.rs#L305-L318) currently accepts only Messages under spending grants. Native routing preserves [reasoning items across tool calls](https://developers.openai.com/api/docs/guides/reasoning) and can reuse Mercury’s [busy checks](https://github.com/zpyoung/mercury-hermes-rust-rewrite/blob/5c61908b4130405909786b1bfe79191d37ebf374/crates/gateway/src/provider.rs#L194-L244).

## Glossary

A **connection** identifies the provider and account or endpoint on the computer running Avatar (the **host**). **Unattended work** starts without an owner message, such as a scheduled wake. A **rate** is the price per unit of token usage. A **quota** is a provider’s own allowance.

## Deferred Ideas

None.

## Status & amendments

Status: Approved 2026-12-15, including Avatar connection mock v1. [Technical spec](tech.md) covers the gateway, host and settings contracts.
