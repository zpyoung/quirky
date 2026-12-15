import { useEffect, useRef, useState } from 'react'
import { fetchMercuryAccounts, fetchMercuryModels } from '@/runtime/use-mercury-connections'
import type {
  MercuryAccount,
  MercuryCatalogModel,
  MercuryDestination,
  MercuryProvider
} from '../../../shared/mercury-connections'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'

export type MercuryDiscoveryState = {
  accounts: MercuryAccount[]
  setAccounts: React.Dispatch<React.SetStateAction<MercuryAccount[]>>
  accountsLoading: boolean
  accountsError: string | null
  refreshAccounts: () => void
  catalogModels: MercuryCatalogModel[]
  modelsLoading: boolean
  modelsError: string | null
  clearModelsError: () => void
  refreshModels: () => void
}

export function useMercuryConnectionDiscovery(args: {
  host: RuntimeClientTarget
  provider: MercuryProvider
  isAccountProvider: boolean
  destination: MercuryDestination | null
  canDiscoverModels: boolean
  apiKey: string
  onResolveDefaultModel: (models: readonly MercuryCatalogModel[]) => void
  onModelsFailed: () => void
}): MercuryDiscoveryState {
  const {
    host,
    provider,
    isAccountProvider,
    destination,
    canDiscoverModels,
    apiKey,
    onResolveDefaultModel,
    onModelsFailed
  } = args
  const [accounts, setAccounts] = useState<MercuryAccount[]>([])
  const [accountsLoading, setAccountsLoading] = useState(false)
  const [accountsError, setAccountsError] = useState<string | null>(null)
  const [accountsNonce, setAccountsNonce] = useState(0)

  const [catalogModels, setCatalogModels] = useState<MercuryCatalogModel[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [modelsNonce, setModelsNonce] = useState(0)
  const lastRefresh = useRef(0)

  const resolveRef = useRef(onResolveDefaultModel)
  resolveRef.current = onResolveDefaultModel
  const failRef = useRef(onModelsFailed)
  failRef.current = onModelsFailed

  useEffect(() => {
    if (!isAccountProvider) {
      setAccounts([])
      setAccountsLoading(false)
      setAccountsError(null)
      return
    }
    let stale = false
    setAccountsLoading(true)
    setAccountsError(null)
    void fetchMercuryAccounts(host, provider)
      .then((list) => {
        if (!stale) {
          setAccounts(list)
        }
      })
      .catch((caught: unknown) => {
        if (!stale) {
          setAccounts([])
          setAccountsError(caught instanceof Error ? caught.message : String(caught))
        }
      })
      .finally(() => {
        if (!stale) {
          setAccountsLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [host, provider, isAccountProvider, accountsNonce])

  useEffect(() => {
    const explicit = lastRefresh.current !== modelsNonce
    lastRefresh.current = modelsNonce
    // typing a key or an arbitrary host URL must not send a network request
    if (!destination || !canDiscoverModels || (!explicit && (apiKey || destination.endpoint))) {
      setCatalogModels([])
      setModelsLoading(false)
      setModelsError(null)
      return
    }
    let stale = false
    setCatalogModels([])
    setModelsLoading(true)
    setModelsError(null)
    const keyParam = apiKey.trim() || undefined
    void fetchMercuryModels(host, destination, keyParam)
      .then((models) => {
        if (stale) {
          return
        }
        setCatalogModels(models)
        resolveRef.current(models)
      })
      .catch((caught: unknown) => {
        if (!stale) {
          setCatalogModels([])
          setModelsError(caught instanceof Error ? caught.message : String(caught))
          failRef.current()
        }
      })
      .finally(() => {
        if (!stale) {
          setModelsLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [host, destination, canDiscoverModels, apiKey, modelsNonce])

  return {
    accounts,
    setAccounts,
    accountsLoading,
    accountsError,
    refreshAccounts: () => setAccountsNonce((n) => n + 1),
    catalogModels,
    modelsLoading,
    modelsError,
    clearModelsError: () => setModelsError(null),
    refreshModels: () => setModelsNonce((n) => n + 1)
  }
}
