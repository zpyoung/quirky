# Managed Mercury connections

Status: Implementation contract for the [approved behavior](logic.md). Paths from Quirky root unless marked Rust, which starts at the signed fork tag `quirky-mercury-0.3.0-5c61908b4130`.

## Architecture and code references

[Connections](logic.md#connecting): `src/main/runtime/rpc/methods/mercury-profiles.ts` owns validation and local owner authorization. `src/main/mercury/mercury-profiles-host.ts` composes credentials, account discovery, relay and `MercuryProfileService`. `mercury-profile-registry.ts` retains legacy defaults and stores an optional active connection and remembered nonsecret references per Avatar. The active connection determines the model, billing and credential at launch and admission. `mercury-owner-process.ts` continues to give the owner only a loopback URL and route token.

## Data models and interfaces

[Avatar connection](logic.md#screens). In `src/shared/mercury-connections.ts` the following are exported TypeScript types (all fields required unless marked optional):

```ts
// SCHEMA:
type MercuryProvider =
  | 'anthropic'
  | 'openai'
  | 'openrouter'
  | 'opencode_go'
  | 'commandcode'
  | 'openai-codex'
  | 'nous'
  | 'minimax-oauth'
  | 'qwen-oauth'
  | 'xai-oauth'
  | 'custom'
  | 'cliproxyapi'
type MercuryProtocol = 'messages' | 'chat' | 'responses'
type MercuryRates = { input: number; output: number; cacheRead: number; cacheWrite: number }
type MercuryBilling = { kind: 'flat' } | { kind: 'token'; rates?: MercuryRates }
type MercuryConnection = {
  provider: MercuryProvider
  model: string
  protocol: MercuryProtocol
  billing: MercuryBilling
  endpoint?: string
  accountId?: string
  group?: string
}
type MercuryDestination = {
  provider: MercuryProvider
  endpoint?: string
  accountId?: string
  group?: string
}
type MercuryAccount = { id: string; label: string }
type MercuryCatalogModel = {
  id: string
  protocol: MercuryProtocol
  rates?: MercuryRates
  group?: string
}
type MercuryLogin = { id: string; url: string; code: string }
type MercuryConnectionSettings = {
  active: MercuryConnection
  saved: MercuryConnection[]
  revision: number
  supported: boolean
  local: boolean
  limitApplies: boolean
}
```

`MERCURY_PROVIDERS` is a readonly array of `{id: MercuryProvider; label: string; kind: 'key' | 'account' | 'endpoint'; billing: 'flat' | 'token' | 'choose'; protocol: MercuryProtocol}`. `mercuryProvider(id: MercuryProvider)` returns one entry. `MercuryProfileStatus.connection?: MercuryConnectionSettings` in `src/shared/mercury-profiles.ts` appears only for Avatar on a new host. Its legacy `model` stays Anthropic-only for old clients. Remote clients see only safe summaries, never credentials. All new RPCs below are Avatar-only, owner-local; no target argument. Register under `mercuryProfiles.`:

- `accounts({provider}) → MercuryAccount[]`; `beginLogin({provider}) → MercuryLogin`; `finishLogin({id}) → MercuryAccount`; `cancelLogin({id}) → void`. Qwen uses a CLI-connected account rather than device login.
- `models({destination: MercuryDestination, apiKey?: string}) → MercuryCatalogModel[]`.
- `connect({connection: MercuryConnection, revision: number, consent: true, shareHistory: boolean, apiKey?: string}) → MercuryProfileStatus`; `disconnect({destination: MercuryDestination, revision: number}) → MercuryProfileStatus`.

Host controls provider URLs, protocol selection and billing kind. Only custom/proxy destinations admit an endpoint and explicit billing choice. Validate catalog-backed routes against host discovery before activating. Do not accept a client-supplied upstream URL on a named connection. Revision changes invalidate stale confirmation. Remember credentials by identity, not model. New URLs do not inherit secrets.

`active` starts at the saved Anthropic model. Disconnecting the current identity retains its selection but removes authorization, never falls back. `saved` excludes disconnected identities. The signed manifest’s `features` and the running gateway must both advertise `quirky-native-providers-v1` for native connections. In Rust, include this feature in `packaging/quirky/write-manifest.sh` and keep the original signed release immutable.

## Native contracts

[Native routing](logic.md#one-active-connection-per-avatar):

- Rust `crates/engine/src/spend_grant.rs` and `provider.rs`, `crates/gateway/src/spend_budget.rs`: in managed mode, accept an exact loopback relay ending `/v1/messages`, `/v1/chat/completions` or `/v1/responses`. Infer protocol from the exact suffix under hard grants. No new env var. Require exact endpoint AND matching native protocol on every request. Retain Messages `x-api-key` and use bearer route tokens on both OpenAI wires. Advertise `quirky-native-providers-v1` in `runtime.describe.capabilities`. Preserve grant v1 and existing execution-policy checks. Reuse native wire serializers, continuation, streaming, tool handling and retries. No plaintext provider secret or override to a different destination.
- `src/main/mercury/mercury-messages-relay.ts`: `MercuryRouteGrant.connection?: MercuryConnection`, `authorizeUpstream?: () => Promise<{url: URL; headers: Record<string,string>}>` are immutable per launch. When present use that resolver instead of opening an Anthropic credential; it supplies all upstream authentication and version headers. Model still checked by admit(). Match the exact path, protocol and token, reserve before sending, derive bounded request shape and normalize JSON/SSE usage on all wires. Never leak grant headers or relay credentials. Keep legacy routes untouched when absent. No redirects. Settlement remains once per attempt.
- `src/main/mercury/mercury-accounts.ts` exports `MercuryAccounts` constructed with `(credentials: MercuryProviderCredentials, root: string)`. Methods `accounts(provider: MercuryProvider)`, `beginLogin(provider: MercuryProvider)`, `finishLogin(id: string)`, `cancelLogin(id: string)` return promises of the RPC results above. `models(destination: MercuryDestination, apiKey: string | null): Promise<MercuryCatalogModel[]>` and `authorize(connection: MercuryConnection, apiKey: string | null): Promise<{url: URL; headers: Record<string,string>}>` resolve account credentials internally. `disconnect(provider: MercuryProvider, accountId: string): Promise<void>` forgets only Avatar’s saved link, not an external login. Restrict discovered URLs to provider trust boundaries; preserve Command Code ZDR. Login and refresh errors never include secrets.

`issue()` must emit the matching loopback suffix for the chosen protocol. Grant metadata must distinguish flat and unknown cost from priced zero even where a numeric SQL column requires zero reserved dollars. Expose unknown estimates as unknown to consumers. `unattendedReady` waives the minimum-limit requirement only for flat billing.

## Authorization and switching

[Spending](logic.md#spending): in `src/main/mercury/mercury-profile-spending.ts`, add `MercuryProfileSpendingDeps.connection?: (slot: MercuryProfileSlot) => MercuryConnection | undefined`. Read the actual model from connection when present. Persist grant-bound provider, billing and rates through `mercury-spend-turn.ts`, `mercury-spend-ledger.ts`, `mercury-spend-schema.ts` and `mercury-spend-reservation.ts`. Include `MercurySpendProfileSummary.billing?: MercuryBilling` and `unknownCost?: boolean` in `src/shared/mercury-spend.ts`. Flat connections skip every dollar check, not pause or grant validation. Unknown token rates require input only with applicable limits, checked again inside reservations. Existing grants keep original prices; counts with unavailable cost must not appear as a zero estimate. Preserve priced unattended requirements and all legacy paths.

[Switching](logic.md#switching-and-recovery): `src/main/mercury-supervisor/mercury-supervisor-startup.ts` exports `switchAvatarMercuryConnection(shareHistory: boolean, write: () => Promise<void>): Promise<void>`. Refuse while busy and serialize against new turns. Call write exactly once only when safe (the caller closes sessions and retires the old owner before committing the new route). Reuse `src/main/avatar/avatar-runtime.ts` and `avatar-engine-plan.ts` lifecycle for fresh or explicit resume; retain readable history, block unsent queue replay durably and keep held messages reviewable. Rejected writes leave the prior session resumable.

## Fences, migration and rollback

[Compatibility](logic.md#one-active-connection-per-avatar): always check host authority, revoke stale grants and require signed gateway support before enabling native selection. Never edit the signed manifest, approval or signing request to fake availability. Actual release requires reviewed fork merge, approved build digests, protected signing and qualification. Keep existing Anthropic and Bot defaults readable. Reject legacy edits that could target a new provider ambiguously. Never expose unredacted provider errors, real keys, refresh tokens or account files. Ask before changing host permissions, billing policy or rollout gates.

## Testing and non-goals

[Scenarios](logic.md#behavior-and-scenarios): extend `mercury-messages-relay.test.ts`, `mercury-spend-ledger.test.ts`, `mercury-profile-service.test.ts`, `avatar-runtime.test.ts`, native grant tests and `tests/e2e/mercury-profile-settings.spec.ts`. Require correct protocol, tools and usage, model/route rejection, no cross-account credential use, opt-in, pause, unknown vs flat rates, held queue across restart, and every [screen state](logic.md#screens). Use isolated providers and a real managed gateway in CI. No Bot picker, automatic fallback or unsigned production install.
