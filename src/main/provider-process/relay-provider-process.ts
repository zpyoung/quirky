import type { ProviderProcessLaunch } from './provider-process-launch'
import { providerProcessAbsent, type ProviderOwnershipJournal } from './provider-ownership-journal'
import {
  spawnManagedProviderProcess,
  type ManagedProviderProcess,
  type ProviderProcessExit
} from './managed-provider-process'
import { supervisedProviderSpawnFailure } from './provider-spawn-failure-report'
import {
  isProviderGroupReplacement,
  type ProviderGroupIdentity
} from './provider-group-orphan-guard'
import { readPosixProcessRow } from './provider-process-row-read'

const PROVIDER_RELAY_START_TIMEOUT_MS = 10_000
const PROVIDER_GROUP_RECHECK_INTERVAL_MS = 2_000

type RelayProviderOutcome = { pid: number } | { spawnError: { code: string; message: string } }

export type RelayProviderExitProof = {
  groupSwept: Promise<void>
  groupReplacement?: Promise<void>
  groupGone: (root: ProviderProcessExit) => boolean
}

/** Waits for the real provider PID and its ownership proof, not just the supervisor's spawn. */
export function spawnRelayProviderProcess(
  launch: ProviderProcessLaunch,
  journal: ProviderOwnershipJournal
): {
  managed: ManagedProviderProcess
  started: Promise<RelayProviderOutcome>
  exitProof: RelayProviderExitProof
} {
  const started = Promise.withResolvers<RelayProviderOutcome>()
  const swept = Promise.withResolvers<void>()
  const replacement = Promise.withResolvers<void>()
  let sweepFinished = false
  let pgid: number | undefined
  let group: ProviderGroupIdentity | undefined
  let groupRetired = false
  let recheckAfter = 0
  let publication: Promise<string | null> | undefined
  const completeSweep = (retired = false): void => {
    sweepFinished = true
    groupRetired ||= retired
    swept.resolve()
  }
  const retireGroup = (identity: ProviderGroupIdentity, knownGone: boolean): void => {
    if (knownGone) {
      completeSweep(true)
    }
    void publication
      ?.then((path) => (path ? journal.retire(path, identity, knownGone) : false))
      .then(completeSweep, () => completeSweep())
  }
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
      onProven: (identity) => {
        // The report alone has no start marker; only the supervisor's proof can distinguish reuse.
        group = identity
        publication = journal.publish(identity).then(
          (path) => {
            started.resolve({ pid: identity.pgid })
            return path
          },
          (error: unknown) => {
            fail(error)
            return null
          }
        )
      },
      onSwept: (verdict) => {
        const pid = pgid
        if (group && verdict !== 'refused' && verdict !== 'unproven') {
          retireGroup(group, verdict !== 'killed')
          return
        }
        if (pid !== undefined && !publication) {
          if (verdict === 'unproven' && providerProcessAbsent(-pid)) {
            started.resolve({ pid })
          } else {
            fail(new Error('Provider ownership could not be proven'))
          }
        }
        completeSweep()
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
    exitProof: {
      groupReplacement: replacement.promise,
      groupSwept: swept.promise,
      groupGone: (root) => {
        if (root.processless) {
          return true
        }
        if (pgid !== undefined) {
          if (groupRetired || providerProcessAbsent(-pgid)) {
            return true
          }
          const proven = group
          if (proven && sweepFinished && performance.now() >= recheckAfter) {
            recheckAfter = performance.now() + PROVIDER_GROUP_RECHECK_INTERVAL_MS
            void readPosixProcessRow(proven.pgid).then((leader) => {
              if (isProviderGroupReplacement(proven, leader)) {
                retireGroup(proven, true)
                replacement.resolve()
              }
            })
          }
          return false
        }
        return (
          sweepFinished && supervisedProviderSpawnFailure(root.code, managed.stderrTail()) !== null
        )
      }
    },
    started: started.promise.finally(() => {
      clearTimeout(timeout)
      managed.child.off('error', fail)
      managed.child.off('close', onClose)
    })
  }
}
