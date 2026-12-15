import { translate } from '@/i18n/i18n'
import {
  MERCURY_PROVIDERS,
  MercuryApiKey,
  MercuryIdentifier,
  mercuryEndpointUrl,
  mercuryProvider,
  type MercuryAccount,
  type MercuryBilling,
  type MercuryCatalogModel,
  type MercuryConnection,
  type MercuryConnectionSettings,
  type MercuryDestination,
  type MercuryLogin,
  type MercuryProtocol,
  type MercuryProvider,
  type MercuryRates
} from '../../../shared/mercury-connections'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { callRuntimeRpc } from './runtime-rpc-client'

export type MercuryProviderOption = (typeof MERCURY_PROVIDERS)[number]

export type MercuryProviderGroup = {
  kind: MercuryProviderOption['kind']
  providers: readonly MercuryProviderOption[]
}

export const MERCURY_PROVIDER_GROUPS: readonly MercuryProviderGroup[] = [
  { kind: 'key', providers: MERCURY_PROVIDERS.filter((item) => item.kind === 'key') },
  { kind: 'account', providers: MERCURY_PROVIDERS.filter((item) => item.kind === 'account') },
  { kind: 'endpoint', providers: MERCURY_PROVIDERS.filter((item) => item.kind === 'endpoint') }
]

export function defaultEndpointForProvider(provider: MercuryProvider): string {
  if (provider === 'cliproxyapi') {
    return 'http://127.0.0.1:8317/v1'
  }
  if (provider === 'custom') {
    return 'http://localhost:11434/v1'
  }
  return ''
}

export function normalizeEndpoint(raw: string): string | null {
  return mercuryEndpointUrl(raw.trim())?.href.replace(/\/+$/, '') ?? null
}

export function isValidIdentifier(raw: string): boolean {
  return MercuryIdentifier.safeParse(raw).success
}

export function isValidApiKeyInput(raw: string): boolean {
  return MercuryApiKey.safeParse(raw).success
}

export function supportsProtocolChoice(provider: MercuryProvider): boolean {
  const config = mercuryProvider(provider)
  return config.kind === 'endpoint' || provider === 'commandcode' || provider === 'opencode_go'
}

export function allowsKeylessModels(provider: MercuryProvider): boolean {
  return (
    provider === 'openrouter' ||
    provider === 'commandcode' ||
    provider === 'custom' ||
    provider === 'cliproxyapi'
  )
}

export function buildMercuryDestination(args: {
  provider: MercuryProvider
  accountId: string
  endpoint: string
  group: string
}): MercuryDestination | null {
  const config = mercuryProvider(args.provider)
  if (config.kind === 'account') {
    const accountId = args.accountId.trim()
    if (!isValidIdentifier(accountId)) {
      return null
    }
    return { provider: args.provider, accountId }
  }
  if (config.kind === 'endpoint') {
    const endpoint = normalizeEndpoint(args.endpoint)
    if (!endpoint) {
      return null
    }
    const group = args.group.trim()
    return {
      provider: args.provider,
      endpoint,
      ...(args.provider === 'cliproxyapi' && isValidIdentifier(group) ? { group } : {})
    }
  }
  return { provider: args.provider }
}

export function isSameMercuryDestination(a: MercuryDestination, b: MercuryDestination): boolean {
  if (a.provider !== b.provider) {
    return false
  }
  const config = mercuryProvider(a.provider)
  if (config.kind === 'account') {
    return a.accountId === b.accountId
  }
  if (config.kind === 'endpoint') {
    return (
      normalizeEndpoint(a.endpoint ?? '') === normalizeEndpoint(b.endpoint ?? '') &&
      (a.provider !== 'cliproxyapi' || (a.group ?? '') === (b.group ?? ''))
    )
  }
  return true
}

export function findSavedMercuryConnection(
  settings: MercuryConnectionSettings,
  destination: MercuryDestination
): MercuryConnection | null {
  return settings.saved.find((entry) => isSameMercuryDestination(entry, destination)) ?? null
}

export function parseRatePerMillion(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return null
  }
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num < 0 || num > 100_000) {
    return Number.NaN
  }
  return num
}

export function protocolLabel(protocol: MercuryProtocol): string {
  switch (protocol) {
    case 'messages':
      return 'Messages'
    case 'chat':
      return 'Chat Completions'
    case 'responses':
      return 'Responses'
  }
}

export function isBusySwitchError(caught: unknown): boolean {
  const text = caught instanceof Error ? caught.message : String(caught)
  return /\bbusy\b|active turn|turn in progress|still running/i.test(text)
}

export function fetchMercuryAccounts(
  host: RuntimeClientTarget,
  provider: MercuryProvider
): Promise<MercuryAccount[]> {
  return callRuntimeRpc<MercuryAccount[]>(host, 'mercuryProfiles.accounts', { provider })
}

export function beginMercuryLogin(
  host: RuntimeClientTarget,
  provider: MercuryProvider
): Promise<MercuryLogin> {
  return callRuntimeRpc<MercuryLogin>(host, 'mercuryProfiles.beginLogin', { provider })
}

export function finishMercuryLogin(host: RuntimeClientTarget, id: string): Promise<MercuryAccount> {
  return callRuntimeRpc<MercuryAccount>(host, 'mercuryProfiles.finishLogin', { id })
}

export function cancelMercuryLogin(host: RuntimeClientTarget, id: string): Promise<void> {
  return callRuntimeRpc<void>(host, 'mercuryProfiles.cancelLogin', { id })
}

export function fetchMercuryModels(
  host: RuntimeClientTarget,
  destination: MercuryDestination,
  apiKey?: string
): Promise<MercuryCatalogModel[]> {
  const trimmed = apiKey?.trim()
  return callRuntimeRpc<MercuryCatalogModel[]>(host, 'mercuryProfiles.models', {
    destination,
    ...(trimmed ? { apiKey: trimmed } : {})
  })
}

export type MercuryDraftReviewInput = {
  provider: MercuryProvider
  destination: MercuryDestination | null
  endpoint: string
  group: string
  accountId: string
  accounts: readonly MercuryAccount[]
  apiKey: string
  isSaved: boolean
  chosenModel: string
  selectedCatalogModel: MercuryCatalogModel | null
  protocolChoice: MercuryProtocol
  effectiveBillingKind: 'flat' | 'token' | null
  needsRates: boolean
  rateInput: string
  rateOutput: string
  rateCacheRead: string
  rateCacheWrite: string
}

export type MercuryDraftReviewResult =
  | { ok: false; error: string }
  | {
      ok: true
      connection: MercuryConnection
      accountLabel: string | null
      apiKey?: string
      ratesLabel: string
    }

export function validateMercuryDraftConnection(
  draft: MercuryDraftReviewInput
): MercuryDraftReviewResult {
  const cfg = mercuryProvider(draft.provider)
  if (cfg.kind === 'endpoint' && !normalizeEndpoint(draft.endpoint)) {
    return {
      ok: false,
      error: translate(
        'components.mercury-connection.errorEndpoint',
        'Enter a valid HTTPS or localhost HTTP endpoint URL without credentials, query or fragment.'
      )
    }
  }
  if (!draft.destination) {
    return {
      ok: false,
      error:
        cfg.kind === 'account'
          ? translate(
              'components.mercury-connection.errorAccount',
              'Choose or connect an account first.'
            )
          : translate(
              'components.mercury-connection.errorDestination',
              'Complete the connection destination first.'
            )
    }
  }
  const trimmedKey = draft.apiKey.trim()
  if (cfg.kind === 'key' && !draft.isSaved && trimmedKey === '') {
    return {
      ok: false,
      error: translate('components.mercury-connection.errorKey', 'Enter an API key to connect.')
    }
  }
  if (trimmedKey !== '' && !isValidApiKeyInput(trimmedKey)) {
    return {
      ok: false,
      error: translate(
        'components.mercury-connection.errorKeyFormat',
        'API keys must contain only printable characters without spaces.'
      )
    }
  }
  const model = draft.chosenModel.trim()
  if (!isValidIdentifier(model)) {
    return {
      ok: false,
      error: translate(
        'components.mercury-connection.errorModel',
        'Choose or enter a valid model ID.'
      )
    }
  }
  if (draft.effectiveBillingKind === null) {
    return {
      ok: false,
      error: translate(
        'components.mercury-connection.errorBilling',
        'Choose how this endpoint bills before connecting.'
      )
    }
  }

  let rates: MercuryRates | undefined = draft.selectedCatalogModel?.rates
  if (draft.effectiveBillingKind === 'token' && !rates && draft.needsRates) {
    const input = parseRatePerMillion(draft.rateInput)
    const output = parseRatePerMillion(draft.rateOutput)
    const cacheRead = parseRatePerMillion(draft.rateCacheRead) ?? input
    const cacheWrite = parseRatePerMillion(draft.rateCacheWrite) ?? input
    if (
      input === null ||
      output === null ||
      cacheRead === null ||
      cacheWrite === null ||
      Number.isNaN(input) ||
      Number.isNaN(output) ||
      Number.isNaN(cacheRead) ||
      Number.isNaN(cacheWrite)
    ) {
      return {
        ok: false,
        error: translate(
          'components.mercury-connection.errorRates',
          'Enter valid non-negative rates ($ per million tokens) for input and output, or remove the spending limit.'
        )
      }
    }
    rates = { input, output, cacheRead, cacheWrite }
  }

  const billing: MercuryBilling =
    draft.effectiveBillingKind === 'flat'
      ? { kind: 'flat' }
      : rates
        ? { kind: 'token', rates }
        : { kind: 'token' }

  const protocol: MercuryProtocol =
    draft.selectedCatalogModel?.protocol &&
    (supportsProtocolChoice(draft.provider) || draft.selectedCatalogModel.protocol === cfg.protocol)
      ? draft.selectedCatalogModel.protocol
      : supportsProtocolChoice(draft.provider)
        ? draft.protocolChoice
        : cfg.protocol

  const resolvedGroup =
    draft.provider === 'cliproxyapi'
      ? (draft.selectedCatalogModel?.group ?? (draft.group.trim() || undefined))
      : undefined

  const connection: MercuryConnection = {
    ...draft.destination,
    ...(resolvedGroup ? { group: resolvedGroup } : {}),
    model,
    protocol,
    billing
  }

  const accountLabel =
    cfg.kind === 'account'
      ? (draft.accounts.find((item) => item.id === draft.accountId)?.label ?? draft.accountId)
      : null

  const ratesLabel =
    billing.kind === 'flat'
      ? translate('components.mercury-connection.billingFlat', 'No per-token pricing')
      : billing.rates
        ? translate(
            'components.mercury-connection.billingTokenRates',
            'Billed per token (${{input}}/${{output}} per M)',
            { input: billing.rates.input, output: billing.rates.output }
          )
        : translate(
            'components.mercury-connection.billingTokenUnknown',
            'Billed per token (rates unknown)'
          )

  return {
    ok: true,
    connection,
    accountLabel,
    apiKey: trimmedKey || undefined,
    ratesLabel
  }
}
