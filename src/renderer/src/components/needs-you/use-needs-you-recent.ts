import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import type { NeedsYouHostRef } from '@/store/slices/needs-you/needs-you-host-state'
import { readLocalAvatarRules } from '@/components/avatar/use-avatar-state'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type { NeedsYouItem } from '../../../../shared/needs-you/needs-you-types'
import { readNeedsYouRecent } from './needs-you-client'

export type NeedsYouRecentEntry = {
  key: string
  host: NeedsYouHostRef
  item: NeedsYouItem
  ruleLabel: string | null
}

const REFRESH_DEBOUNCE_MS = 300

function localRuleId(item: NeedsYouItem): string | undefined {
  if (
    item.hostId === LOCAL_EXECUTION_HOST_ID &&
    item.remoteItemId === null &&
    item.resolution?.by === 'rule'
  ) {
    return item.resolution.ruleId
  }
  return undefined
}

async function readHostRecent(
  host: NeedsYouHostRef,
  includeRuleLabels: boolean
): Promise<NeedsYouRecentEntry[]> {
  const items = await readNeedsYouRecent(host)
  // A paired runtime can read Recent but does not have the Rules view's catalog permission.
  const catalog =
    includeRuleLabels &&
    host.hostKey === LOCAL_EXECUTION_HOST_ID &&
    host.environmentId === null &&
    items.some(localRuleId)
      ? await readLocalAvatarRules()
      : null
  let labels: Map<string, string> | undefined
  if (catalog) {
    labels = new Map()
    for (const rule of catalog.rules) {
      labels.set(rule.id, rule.text)
    }
  }
  return items.map((item) => {
    const ruleId = labels && localRuleId(item)
    const ruleLabel = (ruleId && labels?.get(ruleId)?.trim()) || null
    return { key: `${host.hostKey}:${item.id}`, host, item, ruleLabel }
  })
}

/** The last 7 days of ended items across every ledger host, newest first. */
export function useNeedsYouRecent({ includeRuleLabels = false } = {}): {
  entries: readonly NeedsYouRecentEntry[]
  loaded: boolean
} {
  const hosts = useAppStore((state) => state.needsYouHosts)
  // Each change to what is open can end an item, so Recent is read again after any of them.
  const openFingerprint = Object.values(hosts)
    .map((host) =>
      host.mode === 'no-contact'
        ? `${host.hostKey}:-`
        : `${host.hostKey}:${host.items.map((item) => `${item.id}@${item.updatedAt}`).join(',')}`
    )
    .join('|')
  const [state, setState] = useState<{ entries: readonly NeedsYouRecentEntry[]; loaded: boolean }>({
    entries: [],
    loaded: false
  })
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      const ledgerHosts = Object.values(useAppStore.getState().needsYouHosts).filter(
        (host) => host.mode === 'ledger'
      )
      void Promise.all(
        ledgerHosts.map((host) => readHostRecent(host, includeRuleLabels).catch(() => []))
      ).then((groups) => {
        if (live) {
          setState({
            entries: groups.flat().sort((a, b) => endedAt(b.item) - endedAt(a.item)),
            loaded: true
          })
        }
      })
    }, REFRESH_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [openFingerprint, includeRuleLabels])
  return state
}

/** When the item ended, falling back to its last change for rows from before resolutions were recorded. */
export function endedAt(item: NeedsYouItem): number {
  return item.resolution?.at ?? item.updatedAt
}
