// The check plans of one host's chats, and the narrow view of one that a chat's own agent gets.

import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import type { VerificationChecklist } from '../../../shared/verification-checklist'
import type { StructuredAgentSessionHostDeps } from '../agent-session-wire/structured-agent-session-host-types'
import type { TurnObserverJournal } from '../agent-session-wire/structured-agent-session-turn-observer'
import { structuredAgentSessionConversationFence } from '../agent-session-wire/structured-agent-session-provider-child'
import { hostTurnWorkspace } from '../turn-review/snapshots/host-turn-workspace'
import { CheckPlanObserver } from './check-plan-observer'
import { CheckPlanRecords } from './check-plan-records'
import {
  CheckPlanService,
  type CheckEvidence,
  type CheckPlanServiceDeps
} from './check-plan-service'
import { readGitHubChecks } from './ci-check-evidence'

// Within the time a module gives its request.
const TURN_END_LIMIT_MS = 5_000

/** What an agent's module may do with its chat's plan: read it, and propose test files. */
export type ChatCheckPlan = {
  /** As of the end of the turn that is running, if one is. */
  checklist(): Promise<VerificationChecklist | null>
  evidence(checkId: string): Promise<CheckEvidence | null>
  /** How the check last ended here, on whatever files; null when it never did. */
  lastEnd(checkId: string): { passed: boolean; at: number } | null
  /** Asks for the permitted check that covers each file. It never says one ran. */
  linkTests(source: string, paths: readonly string[]): Promise<void>
}

function linkedTest(source: string, path: string): unknown {
  return {
    id: `${source}:${createHash('sha256').update(path).digest('hex').slice(0, 16)}`,
    source,
    kind: 'tests',
    title: path.slice(-160),
    checkId: null,
    path,
    condition: null,
    needsLiveFailure: false,
    basis: { input: null, policyDigest: null }
  }
}

function chatCheckPlan(
  {
    service,
    records,
    directory,
    logger,
    observer
  }: Pick<CheckPlanServiceDeps, 'directory' | 'logger' | 'records'> & {
    service: CheckPlanService
    observer: CheckPlanObserver
  },
  sessionId: string
): ChatCheckPlan {
  return {
    checklist: async () => {
      await observer.turnEnded(sessionId, TURN_END_LIMIT_MS)
      return (await service.judge(sessionId))?.checklist ?? null
    },
    evidence: (checkId) => service.evidence(sessionId, checkId),
    lastEnd: (checkId) => {
      const last = records
        .results(sessionId)
        .filter(
          ({ result: { checkId: id, status } }) =>
            id === checkId && (status === 'passed' || status === 'failed')
        )
        .toSorted(
          (one, other) => Date.parse(one.result.observedAt) - Date.parse(other.result.observedAt)
        )
        .at(-1)?.result
      return last ? { passed: last.status === 'passed', at: Date.parse(last.observedAt) } : null
    },
    linkTests: async (source, paths) => {
      try {
        await service.suggest(sessionId, async () => {
          const root = await directory(sessionId)
          return root === null
            ? []
            : paths
                .map((path) => relative(root, resolve(root, path)))
                .filter((path) => path !== '' && !path.startsWith('..'))
                .map((path) => linkedTest(source, path))
        })
      } catch (error) {
        logger.warn('linking tests to a chat’s checks failed', {
          scope: 'check-plan',
          sessionId,
          error
        })
      }
    }
  }
}

type HostDeps = Pick<
  StructuredAgentSessionHostDeps,
  'store' | 'resolveWorkspacePath' | 'journalDatabase' | 'logger'
>

export function createHostCheckPlan(deps: () => HostDeps) {
  const records = new CheckPlanRecords(() => deps().journalDatabase)
  const directory = async (sessionId: string) =>
    (await hostTurnWorkspace(deps(), sessionId))?.directory ?? null
  const service = new CheckPlanService({
    records,
    directory,
    member: (sessionId) => {
      const location = deps().store.getRecord(sessionId)?.location
      // A workspace id can hold a path, which has no place in a result other tools read.
      return location
        ? {
            key: `workspace:${createHash('sha256').update(location.workspaceId).digest('hex').slice(0, 24)}`,
            host: location.executionHostId
          }
        : null
    },
    readCi: readGitHubChecks,
    get logger() {
      return deps().logger
    }
  })
  const observer = new CheckPlanObserver({
    service,
    fence: (sessionId) => structuredAgentSessionConversationFence(deps().store, sessionId),
    canWrite: () => !deps().store.readOnly,
    get logger() {
      return deps().logger
    }
  })
  return {
    observe: (sessionId: string, journal: TurnObserverJournal | undefined): void => {
      if (journal) {
        observer.observe(sessionId, journal)
      }
    },
    forget: (sessionId: string) => records.forget(sessionId),
    of: (sessionId: string): ChatCheckPlan =>
      chatCheckPlan({ service, records, directory, logger: deps().logger, observer }, sessionId)
  }
}
