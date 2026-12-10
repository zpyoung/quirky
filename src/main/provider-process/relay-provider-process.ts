import type { ProviderProcessLaunch } from './provider-process-launch'
import { providerProcessAbsent, type ProviderOwnershipJournal } from './provider-ownership-journal'
import {
  spawnManagedProviderProcess,
  type ManagedProviderProcess
} from './managed-provider-process'
import { supervisedProviderSpawnFailure } from './provider-spawn-failure-report'

const PROVIDER_RELAY_START_TIMEOUT_MS = 10_000

type RelayProviderOutcome = { pid: number } | { spawnError: { code: string; message: string } }

/** Waits for the real provider PID and its ownership proof, not just the supervisor's spawn. */
export function spawnRelayProviderProcess(
  launch: ProviderProcessLaunch,
  journal: ProviderOwnershipJournal
): { managed: ManagedProviderProcess; started: Promise<RelayProviderOutcome> } {
  const started = Promise.withResolvers<RelayProviderOutcome>()
  let pgid: number | undefined
  let publication: Promise<string | null> | undefined
  const fail = (error: unknown): void => {
    const code =
      error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'UNKNOWN'
    const message = error instanceof Error ? error.message : 'Provider launch failed'
    started.resolve({ spawnError: { code, message } })
  }
  const managed = spawnManagedProviderProcess(launch, {
    site: 'daemon-provider-relay',
    inheritedEnv: {},
    groupGuard: {
      onReported: (pid) => {
        pgid = pid
      },
      onProven: (group) => {
        publication = journal.publish(group).then(
          (path) => {
            started.resolve({ pid: group.pgid })
            return path
          },
          (error: unknown) => {
            fail(error)
            return null
          }
        )
      },
      onSwept: (verdict) => {
        if (pgid === undefined) {
          return
        }
        const pid = pgid
        if (publication) {
          if (verdict === 'absent' || verdict === 'killed') {
            void publication.then((path) => (path ? journal.retire(path, pid) : undefined))
          }
        } else if (verdict === 'unproven' && providerProcessAbsent(-pid)) {
          // A short-lived CLI can finish before `ps` gets an unambiguous birth; nothing remains to own.
          started.resolve({ pid })
        } else {
          fail(new Error('Provider ownership could not be proven'))
        }
      }
    }
  })
  const timeout = setTimeout(() => {
    fail(Object.assign(new Error('Timed out starting provider'), { code: 'ETIMEDOUT' }))
  }, PROVIDER_RELAY_START_TIMEOUT_MS)
  timeout.unref()
  managed.child.once('error', fail)
  const onClose = (code: number | null): void => {
    if (pgid === undefined) {
      fail(supervisedProviderSpawnFailure(code, managed.stderrTail())?.error)
    }
  }
  managed.child.once('close', onClose)
  return {
    managed,
    started: started.promise.finally(() => {
      clearTimeout(timeout)
      managed.child.off('error', fail)
      managed.child.off('close', onClose)
    })
  }
}
