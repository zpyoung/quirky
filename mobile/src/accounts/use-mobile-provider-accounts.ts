import { useEffect, useState } from 'react'
import {
  ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
  PHONE_PROVIDER_ACCOUNT_SWITCH_RUNTIME_CAPABILITY
} from '../../../src/shared/account-runtime-capabilities'
import type { RpcClient } from '../transport/rpc-client'
import { startRuntimeCapabilityProbe } from '../transport/runtime-capability-probe'
import {
  listAntigravityAccounts,
  selectAntigravityAccount,
  type AntigravityAccountState
} from './provider-account-operations'

type ProviderAccountAuthority = {
  client: RpcClient
  generation: number | undefined
  connectedAt: number | null
  switchAccounts: boolean
  readAntigravity: boolean
}

export function useMobileProviderAccounts(client: RpcClient | null, connected: boolean) {
  const generation = client?.getGeneration?.()
  const connectedAt = client?.getLastConnectedAt?.() ?? null
  const [capabilities, setCapabilities] = useState<ProviderAccountAuthority | null>(null)
  const [snapshot, setSnapshot] = useState<{
    authority: ProviderAccountAuthority
    state: AntigravityAccountState
  } | null>(null)
  const authority =
    connected &&
    capabilities?.client === client &&
    capabilities.generation === generation &&
    capabilities.connectedAt === connectedAt
      ? capabilities
      : null
  const canSwitchProviders = authority?.switchAccounts === true
  const antigravity = snapshot && snapshot.authority === authority ? snapshot.state : null

  useEffect(() => {
    setCapabilities(null)
    if (!client || !connected) {
      return
    }
    return startRuntimeCapabilityProbe(client, (names) => {
      setCapabilities({
        client,
        generation,
        connectedAt,
        switchAccounts: names.includes(PHONE_PROVIDER_ACCOUNT_SWITCH_RUNTIME_CAPABILITY),
        readAntigravity: names.includes(ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY)
      })
    })
  }, [client, connected, connectedAt, generation])

  useEffect(() => {
    setSnapshot(null)
    if (!authority?.readAntigravity) {
      return
    }
    let cancelled = false
    void listAntigravityAccounts(authority.client).then(
      (state) => {
        if (!cancelled) {
          setSnapshot({ authority, state })
        }
      },
      () => {}
    )
    return () => {
      cancelled = true
    }
  }, [authority])

  async function selectAntigravity(accountId: string): Promise<void> {
    if (!authority?.readAntigravity || !authority.switchAccounts) {
      return
    }
    const state = await selectAntigravityAccount(authority.client, accountId)
    setSnapshot((current) => (current?.authority === authority ? { authority, state } : current))
  }

  return { canSwitchProviders, antigravity, selectAntigravity }
}
