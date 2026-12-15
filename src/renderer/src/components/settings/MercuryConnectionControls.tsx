import { useCallback, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import { useMercuryConnectionDiscovery } from '@/runtime/use-mercury-connection-discovery'
import {
  allowsKeylessModels,
  buildMercuryDestination,
  defaultEndpointForProvider,
  findSavedMercuryConnection,
  isBusySwitchError,
  isSameMercuryDestination,
  isValidApiKeyInput,
  validateMercuryDraftConnection
} from '@/runtime/use-mercury-connections'
import type { MercuryProfiles } from '@/runtime/use-mercury-profiles'
import {
  mercurySpendFor,
  notifyMercurySpendChanged,
  useMercurySpend
} from '@/runtime/use-mercury-spend'
import {
  mercuryProvider,
  type MercuryConnection,
  type MercuryConnectionSettings,
  type MercuryProtocol,
  type MercuryProvider
} from '../../../../shared/mercury-connections'
import type {
  MercuryProfileStatus,
  MercuryProfileTarget
} from '../../../../shared/mercury-profiles'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { MercuryConnectionAuth } from './MercuryConnectionAuth'
import { MercuryConnectionStatusBanners } from './MercuryConnectionBanners'
import { EXACT_MODEL_SENTINEL, MercuryConnectionBilling } from './MercuryConnectionBilling'
import { MercuryConnectionDestination } from './MercuryConnectionDestination'
import {
  MercuryConnectionReviewDialog,
  type PendingMercuryConnection
} from './MercuryConnectionReviewDialog'
import { MercurySpendControls } from './MercurySpendControls'

type Props = {
  profile: MercuryProfileStatus
  connection: MercuryConnectionSettings
  profiles: MercuryProfiles
  host: RuntimeClientTarget
  target: MercuryProfileTarget
  busy: boolean
  run: (method: string, params: object) => void
  askReset: () => void
}

export function MercuryConnectionControls({
  profile,
  connection,
  profiles,
  host,
  target,
  busy,
  run,
  askReset
}: Props): React.JSX.Element {
  const { active } = connection
  const initialRates = active.billing.kind === 'token' ? active.billing.rates : undefined
  const [provider, setProvider] = useState<MercuryProvider>(active.provider)
  const [accountId, setAccountId] = useState<string>(active.accountId ?? '')
  const [endpoint, setEndpoint] = useState<string>(
    active.endpoint ?? defaultEndpointForProvider(active.provider)
  )
  const [group, setGroup] = useState<string>(active.group ?? '')
  const [apiKey, setApiKey] = useState('')
  const [modelChoice, setModelChoice] = useState<string>(active.model)
  const [exactModelId, setExactModelId] = useState<string>(active.model)
  const [protocolChoice, setProtocolChoice] = useState<MercuryProtocol>(active.protocol)
  const [billingChoice, setBillingChoice] = useState<'' | 'flat' | 'token'>(
    mercuryProvider(active.provider).billing === 'choose' ? active.billing.kind : ''
  )
  const [rateInput, setRateInput] = useState<string>(initialRates ? String(initialRates.input) : '')
  const [rateOutput, setRateOutput] = useState<string>(
    initialRates ? String(initialRates.output) : ''
  )
  const [rateCacheRead, setRateCacheRead] = useState<string>(
    initialRates ? String(initialRates.cacheRead) : ''
  )
  const [rateCacheWrite, setRateCacheWrite] = useState<string>(
    initialRates ? String(initialRates.cacheWrite) : ''
  )

  const [validationError, setValidationError] = useState<string | null>(null)
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [busyNotice, setBusyNotice] = useState(false)
  const [pendingReview, setPendingReview] = useState<PendingMercuryConnection | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [reconnectSignal, setReconnectSignal] = useState(0)
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null)
  const modelEditedRef = useRef(false)

  const spend = useMercurySpend(host, true)
  const spendProfile = mercurySpendFor(spend.summary, profile.profileKey)
  const hasAnySpendLimit =
    (spend.summary?.shared.some((period) => period.limitMicros !== null) ?? false) ||
    (spendProfile?.periods.some((period) => period.limitMicros !== null) ?? false) ||
    (spendProfile?.controls.turnLimitMicros !== null &&
      spendProfile?.controls.turnLimitMicros !== undefined)
  const limitApplies = connection.limitApplies || hasAnySpendLimit

  const providerConfig = mercuryProvider(provider)
  const destination = useMemo(
    () => buildMercuryDestination({ provider, accountId, endpoint, group }),
    [provider, accountId, endpoint, group]
  )
  const savedEntry = destination ? findSavedMercuryConnection(connection, destination) : null
  const isSaved = savedEntry !== null
  const isActiveDestination = destination ? isSameMercuryDestination(destination, active) : false

  const canDiscoverModels = Boolean(
    destination &&
    (providerConfig.kind === 'account' ||
      providerConfig.kind === 'endpoint' ||
      isSaved ||
      isValidApiKeyInput(apiKey) ||
      allowsKeylessModels(provider))
  )

  const discovery = useMercuryConnectionDiscovery({
    host,
    provider,
    isAccountProvider: providerConfig.kind === 'account',
    destination,
    canDiscoverModels,
    apiKey: isValidApiKeyInput(apiKey) ? apiKey.trim() : '',
    onResolveDefaultModel: (models) => {
      if (modelEditedRef.current) {
        return
      }
      const preferred =
        isActiveDestination && active.model
          ? active.model
          : (savedEntry?.model ?? models[0]?.id ?? '')
      if (preferred && models.some((m) => m.id === preferred)) {
        setModelChoice(preferred)
      } else if (preferred) {
        setModelChoice(EXACT_MODEL_SENTINEL)
        setExactModelId(preferred)
      } else if (models.length > 0) {
        setModelChoice(models[0].id)
      } else {
        setModelChoice(EXACT_MODEL_SENTINEL)
      }
    },
    onModelsFailed: () => {
      if (!modelEditedRef.current) {
        setModelChoice(EXACT_MODEL_SENTINEL)
      }
    }
  })
  const {
    accounts,
    setAccounts,
    accountsLoading,
    accountsError,
    refreshAccounts,
    catalogModels,
    modelsLoading,
    modelsError,
    clearModelsError,
    refreshModels
  } = discovery

  const applyConnectionDraft = useCallback((entry: MercuryConnection) => {
    const cfg = mercuryProvider(entry.provider)
    modelEditedRef.current = false
    setProvider(entry.provider)
    setAccountId(entry.accountId ?? '')
    setEndpoint(
      cfg.kind === 'endpoint' ? (entry.endpoint ?? defaultEndpointForProvider(entry.provider)) : ''
    )
    setGroup(entry.provider === 'cliproxyapi' ? (entry.group ?? '') : '')
    setApiKey('')
    setModelChoice(entry.model)
    setExactModelId(entry.model)
    setProtocolChoice(entry.protocol)
    setBillingChoice(cfg.billing === 'choose' ? entry.billing.kind : '')
    if (entry.billing.kind === 'token' && entry.billing.rates) {
      setRateInput(String(entry.billing.rates.input))
      setRateOutput(String(entry.billing.rates.output))
      setRateCacheRead(String(entry.billing.rates.cacheRead))
      setRateCacheWrite(String(entry.billing.rates.cacheWrite))
    } else {
      setRateInput('')
      setRateOutput('')
      setRateCacheRead('')
      setRateCacheWrite('')
    }
    setValidationError(null)
    setStatusNotice(null)
  }, [])

  const handleProviderChange = (nextProvider: MercuryProvider): void => {
    const nextConfig = mercuryProvider(nextProvider)
    modelEditedRef.current = false
    setProvider(nextProvider)
    setApiKey('')
    clearModelsError()
    setValidationError(null)
    setStatusNotice(null)
    if (nextProvider === active.provider) {
      applyConnectionDraft(active)
      return
    }
    const firstSaved = connection.saved.find(
      (entry: MercuryConnection) => entry.provider === nextProvider
    )
    if (firstSaved && nextConfig.kind === 'key') {
      applyConnectionDraft(firstSaved)
      return
    }
    setAccountId('')
    setEndpoint(defaultEndpointForProvider(nextProvider))
    setGroup('')
    setModelChoice(EXACT_MODEL_SENTINEL)
    setExactModelId('')
    setProtocolChoice(nextConfig.protocol)
    setBillingChoice('')
    setRateInput('')
    setRateOutput('')
    setRateCacheRead('')
    setRateCacheWrite('')
  }

  const selectedCatalogModel = useMemo(
    () =>
      modelChoice === EXACT_MODEL_SENTINEL
        ? null
        : (catalogModels.find((item) => item.id === modelChoice) ?? null),
    [catalogModels, modelChoice]
  )

  const effectiveBillingKind: 'flat' | 'token' | null =
    providerConfig.billing === 'choose'
      ? billingChoice === ''
        ? null
        : billingChoice
      : providerConfig.billing

  const needsRates =
    effectiveBillingKind === 'token' && !selectedCatalogModel?.rates && limitApplies

  const handleDisconnect = (): void => {
    if (!destination) {
      return
    }
    setSubmitting(true)
    setValidationError(null)
    setStatusNotice(null)
    setBusyNotice(false)
    void profiles
      .change('mercuryProfiles.disconnect', { destination, revision: connection.revision })
      .then(() => {
        notifyMercurySpendChanged()
        setApiKey('')
        setStatusNotice(
          translate(
            'components.mercury-connection.disconnectedNotice',
            'Disconnected. Sign in or enter credentials to reconnect.'
          )
        )
        if (providerConfig.kind === 'account') {
          refreshAccounts()
        }
      })
      .catch((caught: unknown) => {
        if (isBusySwitchError(caught)) {
          setBusyNotice(true)
        } else {
          setValidationError(caught instanceof Error ? caught.message : String(caught))
        }
      })
      .finally(() => setSubmitting(false))
  }

  const startReview = (): void => {
    setValidationError(null)
    setStatusNotice(null)
    setBusyNotice(false)
    const result = validateMercuryDraftConnection({
      provider,
      destination,
      endpoint,
      group,
      accountId,
      accounts,
      apiKey,
      isSaved,
      chosenModel: modelChoice === EXACT_MODEL_SENTINEL ? exactModelId : modelChoice,
      selectedCatalogModel,
      protocolChoice,
      effectiveBillingKind,
      needsRates,
      rateInput,
      rateOutput,
      rateCacheRead,
      rateCacheWrite
    })
    if (!result.ok) {
      setValidationError(result.error)
      return
    }
    setPendingReview({
      revision: connection.revision,
      connection: result.connection,
      accountLabel: result.accountLabel,
      apiKey: result.apiKey,
      hasSavedKey: isSaved,
      ratesLabel: result.ratesLabel
    })
  }

  const confirmConnection = (shareHistory: boolean): void => {
    if (!pendingReview) {
      return
    }
    const review = pendingReview
    setSubmitting(true)
    setValidationError(null)
    setBusyNotice(false)
    void profiles
      .change('mercuryProfiles.connect', {
        connection: review.connection,
        revision: review.revision,
        consent: true,
        shareHistory,
        ...(review.apiKey ? { apiKey: review.apiKey } : {})
      })
      .then(() => {
        notifyMercurySpendChanged()
        setPendingReview(null)
        setApiKey('')
        const label = mercuryProvider(review.connection.provider).label
        setStatusNotice(
          shareHistory
            ? translate(
                'components.mercury-connection.connectedShared',
                'Avatar now uses {{provider}} · {{model}}. Continuing this conversation; queued messages stay held for review.',
                { provider: label, model: review.connection.model }
              )
            : translate(
                'components.mercury-connection.connectedFresh',
                'Avatar now uses {{provider}} · {{model}}. Fresh chat ready; queued messages stay held for review.',
                { provider: label, model: review.connection.model }
              )
        )
      })
      .catch((caught: unknown) => {
        setPendingReview(null)
        if (isBusySwitchError(caught)) {
          setBusyNotice(true)
        } else {
          setValidationError(caught instanceof Error ? caught.message : String(caught))
        }
      })
      .finally(() => setSubmitting(false))
  }

  const allDisabled = busy || submitting

  return (
    <div
      className="flex flex-col gap-3 border-l border-border pl-3"
      data-testid="mercury-connection-controls"
    >
      <MercuryConnectionStatusBanners
        profile={profile}
        active={active}
        busyNotice={busyNotice}
        disabled={allDisabled}
        onDismissBusy={() => setBusyNotice(false)}
        onReconnect={(targetProvider, kind) => {
          if (provider !== targetProvider) {
            handleProviderChange(targetProvider)
          }
          if (kind === 'account') {
            if (targetProvider === 'qwen-oauth') {
              refreshAccounts()
            } else {
              setReconnectSignal((n) => n + 1)
            }
          } else {
            setTimeout(() => apiKeyInputRef.current?.focus(), 0)
          }
        }}
      />

      <MercuryConnectionDestination
        connection={connection}
        destination={destination}
        provider={provider}
        endpoint={endpoint}
        group={group}
        disabled={allDisabled}
        onSelectSaved={applyConnectionDraft}
        onProviderChange={handleProviderChange}
        onEndpointChange={(nextEndpoint) => {
          setEndpoint(nextEndpoint)
          setApiKey('')
          setBillingChoice('')
          setGroup('')
          setRateInput('')
          setRateOutput('')
          setRateCacheRead('')
          setRateCacheWrite('')
          clearModelsError()
          setValidationError(null)
        }}
        onGroupChange={setGroup}
      />

      <MercuryConnectionAuth
        key={provider}
        provider={provider}
        host={host}
        accountId={accountId}
        onAccountChange={(next) => {
          modelEditedRef.current = false
          setAccountId(next)
          setValidationError(null)
        }}
        accounts={accounts}
        accountsLoading={accountsLoading}
        accountsError={accountsError}
        onRefreshAccounts={refreshAccounts}
        onAccountConnected={(account) => {
          setAccounts((prev) =>
            prev.some((item) => item.id === account.id) ? prev : [...prev, account]
          )
          setAccountId(account.id)
          refreshAccounts()
        }}
        apiKey={apiKey}
        onApiKeyChange={(next) => {
          setApiKey(next)
          setValidationError(null)
        }}
        isSaved={isSaved}
        isActive={isActiveDestination}
        fingerprint={profile.credential.fingerprint}
        busy={allDisabled}
        onDisconnect={handleDisconnect}
        apiKeyInputRef={apiKeyInputRef}
        reconnectSignal={reconnectSignal}
      />

      <MercuryConnectionBilling
        provider={provider}
        disabled={allDisabled}
        catalogModels={catalogModels}
        modelsLoading={modelsLoading}
        modelsError={modelsError}
        canDiscoverModels={canDiscoverModels}
        onRefreshModels={refreshModels}
        modelChoice={modelChoice}
        onModelChoiceChange={(value, match) => {
          modelEditedRef.current = true
          setModelChoice(value)
          if (match) {
            setProtocolChoice(match.protocol)
          }
          setValidationError(null)
        }}
        exactModelId={exactModelId}
        onExactModelIdChange={(value) => {
          modelEditedRef.current = true
          setExactModelId(value)
          setValidationError(null)
        }}
        protocolChoice={protocolChoice}
        onProtocolChoiceChange={setProtocolChoice}
        billingChoice={billingChoice}
        onBillingChoiceChange={(value) => {
          setBillingChoice(value)
          setValidationError(null)
        }}
        effectiveBillingKind={effectiveBillingKind}
        selectedCatalogModel={selectedCatalogModel}
        limitApplies={limitApplies}
        needsRates={needsRates}
        rateInput={rateInput}
        rateOutput={rateOutput}
        rateCacheRead={rateCacheRead}
        rateCacheWrite={rateCacheWrite}
        onRateChange={(field, value) => {
          setValidationError(null)
          if (field === 'input') {
            setRateInput(value)
          } else if (field === 'output') {
            setRateOutput(value)
          } else if (field === 'cacheRead') {
            setRateCacheRead(value)
          } else {
            setRateCacheWrite(value)
          }
        }}
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={allDisabled}
          data-testid="mercury-connection-review-btn"
          onClick={startReview}
        >
          {translate('components.mercury-connection.reviewChanges', 'Review changes')}
        </Button>
      </div>

      {validationError ? (
        <p role="alert" className="text-xs text-destructive">
          {validationError}
        </p>
      ) : null}
      {statusNotice ? (
        <p role="status" className="text-xs text-muted-foreground">
          {statusNotice}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-4 border-t border-border pt-3">
        <Label htmlFor={`mercury-paused-${profile.profileKey}`}>
          {translate('components.mercury-profile.paused', 'Pause this profile')}
        </Label>
        <Switch
          id={`mercury-paused-${profile.profileKey}`}
          checked={profile.paused}
          disabled={allDisabled}
          onCheckedChange={(paused) => run('mercuryProfiles.setPaused', { target, paused })}
        />
      </div>

      <MercurySpendControls host={host} target={target} profileKey={profile.profileKey} />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={allDisabled}
          onClick={() =>
            run('mercuryProfiles.setArchived', { target, archived: profile.archivedAt === null })
          }
        >
          {profile.archivedAt === null
            ? translate('components.mercury-profile.archive', 'Archive')
            : translate('components.mercury-profile.unarchive', 'Restore')}
        </Button>
        <Button size="sm" variant="outline" disabled={allDisabled} onClick={askReset}>
          {translate('components.mercury-profile.reset', 'Reset…')}
        </Button>
      </div>

      <MercuryConnectionReviewDialog
        pending={pendingReview}
        busy={submitting}
        close={() => setPendingReview(null)}
        confirm={confirmConnection}
      />
    </div>
  )
}
