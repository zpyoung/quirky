import { useEffect, useMemo } from 'react'
import { useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import { loopHostContact, type LoopHostContact } from './loop-host'
import {
  forgetPairedLoops,
  markPairedLoopsUnconfirmed,
  pairedLoopsStore
} from './paired-loops-store'
import { watchPairedLoops } from './paired-loops-poller'

const NO_HOSTS: readonly string[] = []

function useLoopHostContacts(environmentIds: readonly string[]): readonly LoopHostContact[] {
  return useAppStore(
    useShallow((state) =>
      environmentIds.map((id) => loopHostContact(state.runtimeStatusByEnvironmentId.get(id)))
    )
  )
}

/** Polls each reachable host in `environmentIds`, which must keep its identity between renders. */
export function useWatchPairedLoops(environmentIds: readonly string[]): void {
  const contacts = useLoopHostContacts(environmentIds)
  useEffect(() => {
    const releases: (() => void)[] = []
    for (const [index, environmentId] of environmentIds.entries()) {
      switch (contacts[index]) {
        case 'live':
          releases.push(watchPairedLoops(environmentId))
          break
        case 'revoked':
          forgetPairedLoops(environmentId)
          break
        case 'lost':
        case 'too-old':
          markPairedLoopsUnconfirmed(environmentId)
          break
        case undefined:
          break
      }
    }
    return () => {
      for (const release of releases) {
        release()
      }
    }
  }, [environmentIds, contacts])
}

/**
 * Loops on every paired host. `hostIds` can answer now; `lists` also keeps the last list of a host
 * in `lostHostIds`, which may be out of date. A null list means the host never sent one.
 */
export function usePairedLoops(visible: boolean): {
  hostIds: readonly string[]
  lists: ReadonlyMap<string, readonly LoopSnapshot[] | null>
  lostHostIds: readonly string[]
} {
  const environmentIds = useAppStore(
    useShallow((state) => state.runtimeEnvironments.map(({ id }) => id))
  )
  useWatchPairedLoops(visible ? environmentIds : NO_HOSTS)
  const contacts = useLoopHostContacts(environmentIds)
  const reads = useStore(pairedLoopsStore, (state) => state.reads)
  return useMemo(() => {
    const lists = new Map<string, readonly LoopSnapshot[] | null>()
    const lostHostIds: string[] = []
    for (const [index, environmentId] of environmentIds.entries()) {
      const read = reads.get(environmentId)
      const contact = contacts[index]
      if (!read || contact === 'revoked' || (contact !== 'live' && !read.loops)) {
        continue
      }
      lists.set(environmentId, read.loops)
      if (read.loops && (contact !== 'live' || !read.confirmed)) {
        lostHostIds.push(environmentId)
      }
    }
    return {
      hostIds: environmentIds.filter((_, index) => contacts[index] === 'live'),
      lists,
      lostHostIds
    }
  }, [environmentIds, contacts, reads])
}
