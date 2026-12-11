import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import type { NeedsYouHostRef } from '@/store/slices/needs-you/needs-you-host-state'
import type { NeedsYouItem } from '../../../../shared/needs-you/needs-you-types'
import { readNeedsYouRecent, readNeedsYouRuleLabels } from './needs-you-client'

export type NeedsYouRecentEntry = {
  key: string
  host: NeedsYouHostRef
  item: NeedsYouItem
  ruleLabel: string | null
}

const REFRESH_DEBOUNCE_MS = 300

async function readHostRecent(host: NeedsYouHostRef): Promise<NeedsYouRecentEntry[]> {
  const items = await readNeedsYouRecent(host)
  const rules = items.some((item) => item.resolution?.by === 'rule' && item.resolution.ruleId)
    ? await readNeedsYouRuleLabels(host).catch(() => null)
    : null
  return items.map((item) => {
    const resolution = item.resolution
    const ruleLabel =
      resolution?.by === 'rule' && resolution.ruleId
        ? rules?.get(resolution.ruleId)?.trim() || null
        : null
    return { key: `${host.hostKey}:${item.id}`, host, item, ruleLabel }
  })
}

/** The last 7 days of ended items across every ledger host, newest first. */
export function useNeedsYouRecent(): { entries: readonly NeedsYouRecentEntry[]; loaded: boolean } {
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
      void Promise.all(ledgerHosts.map((host) => readHostRecent(host).catch(() => []))).then(
        (groups) => {
          if (live) {
            setState({
              entries: groups.flat().sort((a, b) => endedAt(b.item) - endedAt(a.item)),
              loaded: true
            })
          }
        }
      )
    }, REFRESH_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [openFingerprint])
  return state
}

/** When the item ended, falling back to its last change for rows from before resolutions were recorded. */
export function endedAt(item: NeedsYouItem): number {
  return item.resolution?.at ?? item.updatedAt
}
