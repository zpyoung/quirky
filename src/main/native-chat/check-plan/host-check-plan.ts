// The check plans of one host's chats, and the narrow view of one that a chat's own agent gets.

import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import type {
  VerificationChecklist,
  VerificationItem
} from '../../../shared/verification-checklist'
import type { StructuredAgentSessionHostDeps } from '../agent-session-wire/structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from '../agent-session-wire/structured-agent-session-provider-child'
import { hostTurnWorkspace } from '../turn-review/snapshots/host-turn-workspace'
import {
  CheckCorrections,
  recordedOutput,
  type CheckPlanJournal,
  type CorrectionDecision,
  type CorrectionRun
} from './check-corrections'
import { CheckPlanObserver } from './check-plan-observer'
import {
  CheckPlanRecords,
  type CorrectionProgress,
  type SpentAllowance
} from './check-plan-records'
import {
  CheckPlanService,
  type CheckEvidence,
  type CheckPlanServiceDeps
} from './check-plan-service'
import { readWorkspaceCheckInput } from './workspace-check-input'
import { digestOf } from './check-policy'
import { lastCheckEnd, type LastCheckEnd } from './check-verdicts'
import { readProviderChecks } from './ci-check-evidence'
import { CiResume, type CiResumeSend } from './ci-resume'
import { CompletionClaims } from './completion-claims'
import { failureText } from './correction-request'
import { checksCovering } from './policy-in-force'

// Within the time a module gives its request.
const TURN_END_LIMIT_MS = 5_000

type CoveringCheck = { id: string; title: string; how: 'run' | 'ci' | 'skip' | 'none' }

/** What an agent's module may do with its chat's plan: read it, and propose test files. */
export type ChatCheckPlan = {
  /** As of the end of the turn that is running, if one is. */
  checklist(): Promise<VerificationChecklist | null>
  /** As of now, for a reader in the middle of a turn. What is being corrected reads as pending. */
  current(): Promise<VerificationChecklist | null>
  evidence(checkId: string): Promise<CheckEvidence | null>
  /** Names the exact files of the chat's workspace now; null when they can't be read. */
  files(): Promise<string | null>
  /** The listed checks whose paths cover any of these files, given in full, and where each may run.
   *  None was run for it. */
  covering(paths: readonly string[]): Promise<CoveringCheck[]>
  /** How the check ended on the files as last read, which an Undo can take back to older ones, or
   *  else its last end on any files; null when it never ended. While it is being corrected, a pass
   *  doesn't count yet. */
  lastEnd(checkId: string): LastCheckEnd | null
  /** Asks for the permitted check that covers each file. It never says one ran. */
  linkTests(source: string, paths: readonly string[]): Promise<void>
  /** Whether one correction may start now. An answer that allows it has already used it up. */
  decideCorrection(run: CorrectionRun): Promise<CorrectionDecision>
  /** What became of a correction that was allowed. */
  settleCorrection(operationId: string, state: CorrectionProgress): void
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
    observer,
    corrections,
    claims
  }: Pick<CheckPlanServiceDeps, 'directory' | 'logger' | 'records'> & {
    service: CheckPlanService
    observer: CheckPlanObserver
    corrections: CheckCorrections
    claims: CompletionClaims
  },
  sessionId: string
): ChatCheckPlan {
  return {
    checklist: async () => {
      await observer.turnEnded(sessionId, TURN_END_LIMIT_MS)
      const judged = await service.judge(sessionId)
      return judged && claims.read(sessionId, corrections.withOutcome(sessionId, judged.checklist))
    },
    current: async () => {
      const judged = await service.judge(sessionId)
      return judged && corrections.whileRunning(sessionId, judged.checklist)
    },
    evidence: (checkId) => service.evidence(sessionId, checkId),
    files: async () => {
      const root = await directory(sessionId)
      const read = root === null ? null : await readWorkspaceCheckInput(root)
      return read && read.input.kind !== 'unavailable' ? digestOf(read.input) : null
    },
    covering: async (paths) => {
      const root = await directory(sessionId)
      const started = records.plan(sessionId)?.baseline.policyText ?? null
      const checks = root === null ? [] : await checksCovering(root, started, paths)
      return checks.map(({ id, title, run, ci, skip }) => ({
        id,
        title,
        how: run ? 'run' : ci ? 'ci' : skip ? 'skip' : 'none'
      }))
    },
    decideCorrection: (run) => corrections.decide(sessionId, run),
    settleCorrection: (operationId, state) => {
      if (corrections.settle(sessionId, operationId, state)) {
        observer.recheck(sessionId)
      }
    },
    lastEnd: (checkId) => {
      const isCorrected = corrections.underWay(sessionId)?.checks.includes(checkId)
      return lastCheckEnd(
        checkId,
        service.lastInput(sessionId),
        records.results(sessionId),
        !isCorrected
      )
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
  'store' | 'resolveWorkspacePath' | 'journalDatabase' | 'logger' | 'chatTurnTrace' | 'chatPayer'
>

/** What the host can say of a chat's checks to another chat that goes on with its request. */
export type CheckEvidenceNow = {
  items: VerificationItem[]
  /** Per passed item, when its passing run was first observed (epoch ms). Absent per item
   *  whose pass time cannot be told; never the time this evidence was merely read. */
  passedAt: Record<string, number>
  /** By check, as the host saw it. */
  failures: Record<string, { recordId: string; text: string }>
  /** Names the files they were judged on; null when those can't be read. */
  input: string | null
  /** What the agent said passed and the host has no pass of. */
  claimed: string[]
}

export function createHostCheckPlan(
  deps: () => HostDeps,
  replacedRequest: (sessionId: string) => string | null = () => null,
  decisions?: CheckPlanServiceDeps['decisions'],
  /** Absent, a late CI result only updates the checklist; it never wakes the chat. */
  resume?: { send: CiResumeSend; correctionTurnedOn: (sessionId: string) => boolean },
  /** Told on every checklist publish, CI landing included; the shared-wait wake's event. */
  afterPublish?: (sessionId: string) => void
) {
  const records = new CheckPlanRecords(() => deps().journalDatabase)
  const directory = async (sessionId: string) =>
    (await hostTurnWorkspace(deps(), sessionId))?.directory ?? null
  const member = (sessionId: string) => {
    const location = deps().store.getRecord(sessionId)?.location
    // A workspace id can hold a path, which has no place in a result other tools read.
    return location
      ? {
          key: `workspace:${createHash('sha256').update(location.workspaceId).digest('hex').slice(0, 24)}`,
          host: location.executionHostId
        }
      : null
  }
  const service = new CheckPlanService({
    records,
    directory,
    member,
    readCi: readProviderChecks,
    ...(decisions ? { decisions } : {}),
    get logger() {
      return deps().logger
    }
  })
  const corrections: CheckCorrections = new CheckCorrections({
    records,
    judge: (sessionId) => service.judge(sessionId),
    directory,
    journal: (sessionId) => observer.journal(sessionId),
    spending: {
      read: async (sessionId) => deps().chatPayer?.read(sessionId),
      refusal: (sessionId) => deps().chatPayer?.refusal(sessionId) ?? null
    },
    replacedRequest
  })
  const ciResume = resume
    ? new CiResume({
        records,
        service,
        directory,
        member,
        corrections,
        journal: (sessionId) => observer.journal(sessionId),
        sendTurn: resume.send,
        correctionTurnedOn: resume.correctionTurnedOn,
        held: async (sessionId) => ((await decisions?.(sessionId)) ?? []).length > 0,
        recheck: (sessionId) => observer.recheck(sessionId),
        get logger() {
          return deps().logger
        }
      })
    : null
  const claims: CompletionClaims = new CompletionClaims({
    records,
    journal: (sessionId) => observer.journal(sessionId),
    trace: async (sessionId, turn) =>
      (await deps().chatTurnTrace?.(sessionId, turn)) ?? { state: 'off', evidence: [] },
    recheck: (sessionId) => observer.recheck(sessionId)
  })
  const observer = new CheckPlanObserver({
    service,
    withOutcome: (sessionId, checklist, moment) =>
      claims.follow(
        sessionId,
        checklist,
        corrections.withOutcome(sessionId, checklist, moment.turnItemId),
        moment
      ),
    replaced: (sessionId, checklist) => claims.replaced(sessionId, checklist),
    fence: (sessionId) => structuredAgentSessionConversationFence(deps().store, sessionId),
    canWrite: () => !deps().store.readOnly,
    afterCiRead: (sessionId, review) => {
      afterPublish?.(sessionId)
      return ciResume && review ? ciResume.observe(sessionId, review) : undefined
    },
    get logger() {
      return deps().logger
    }
  })
  return {
    observe: (sessionId: string, journal: CheckPlanJournal | undefined): void => {
      if (journal) {
        observer.observe(sessionId, journal)
      }
    },
    forget: (sessionId: string) => service.forget(sessionId),
    /** Settles once the checklist row in the chat says what holds now. */
    refresh: (sessionId: string) => observer.refreshed(sessionId),
    recheck: (sessionId: string) => observer.recheck(sessionId),
    isWorking: (sessionId: string) => observer.isWorking(sessionId),
    isUntouched: (sessionId: string) => observer.isUntouched(sessionId),
    correctionIds: (sessionId: string) => records.correctionIds(sessionId),
    records,
    spent: (sessionId: string) => corrections.spent(sessionId),
    correctionsLeft: (spent: SpentAllowance) => corrections.left(spent),
    /** Call it before `to` can run. */
    carry: (from: string, to: string, spent: SpentAllowance) => records.carry(from, to, spent),
    async evidenceNow(sessionId: string): Promise<CheckEvidenceNow> {
      const root = await directory(sessionId)
      const [judged, read] = await Promise.all([
        service.judge(sessionId),
        root === null ? null : readWorkspaceCheckInput(root)
      ])
      const input = read && read.input.kind !== 'unavailable' ? digestOf(read.input) : null
      const items = judged?.checklist.items ?? []
      const journal = observer.journal(sessionId)
      const outputOf = (recordId: string) =>
        journal ? recordedOutput(journal, recordId) : undefined
      const passed = new Set(items.filter(({ status }) => status === 'passed').map(({ id }) => id))
      const claimed = judged && (await claims.read(sessionId, judged.checklist))
      const reported = claimed?.claim?.reported ?? []
      return {
        items,
        passedAt: judged?.passedAt ?? {},
        failures: Object.fromEntries(
          (judged?.failures ?? []).map((failure) => [
            `check:${failure.check.id}`,
            { recordId: failure.recorded.id, text: failureText(failure, outputOf, root) }
          ])
        ),
        input,
        claimed: reported
          .filter(({ item, said }) => said === 'passed' && !passed.has(item))
          .map(({ item }) => items.find(({ id }) => id === item)?.title ?? item)
      }
    },
    of: (sessionId: string): ChatCheckPlan =>
      chatCheckPlan(
        { service, records, directory, logger: deps().logger, observer, corrections, claims },
        sessionId
      )
  }
}
