import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { HeimdallApi } from '../../../src/shared/fork-heimdall/api'
import type {
  WatcherFleetEntry,
  WatcherWorker
} from '../../../src/shared/fork-heimdall/fleet-types'
import type { AttemptEntry, EscalationEntry } from '../../../src/shared/fork-heimdall/ledger-types'
import { objectiveCapabilityModes } from '../../../src/shared/fork-heimdall-objective/contract-types'
import type { ObjectiveDetail } from '../../../src/shared/fork-heimdall-objective/detail-types'
import type { ObjectiveDetailRequirements } from '../../../src/shared/fork-heimdall-objective/requirement-contract'
import { unverifiedRequirementEntry } from '../../../src/shared/fork-heimdall-objective/requirement-verification'
import type { HostedReviewEnrollmentPayload } from '../../../src/shared/fork-hosted-review-sitter/types'

export const observedAt = Date.UTC(2026, 11, 29, 12)
export const budget = { wallClockActiveMs: 60 * 60_000, turns: 12 }
export const usage = { activeMs: 18 * 60_000, turns: 4, exhausted: null }
export const repoId = 'storybook-atlas'
export const worktreeId = 'storybook-atlas::review-export'
export const repoPath = '/projects/atlas/review-export'
export const reviewContract: HostedReviewEnrollmentPayload = {
  provider: 'github',
  reviewNumber: 42,
  reviewUrl: 'https://github.com/example/atlas/pull/42',
  branch: 'review-export',
  branchUpdateMode: 'merge-base-update',
  mergeMethod: 'squash',
  mergeCheckScope: 'all'
}

const objectiveContract: ObjectiveDetail['contract'] = {
  objectiveText: 'Ship a CSV export without changing the existing JSON response.',
  tier: 'standard',
  landingBar: 'files-on-disk',
  workspaceKind: 'git',
  maxConcurrency: 3,
  writeTerritory: ['src/export/**'],
  roleAgents: {},
  sitterOverrides: {},
  requirements: { version: 1, mode: 'enforced' }
}

export function watcher(kind: WatcherFleetEntry['entry']['enrollment']['kind']): WatcherFleetEntry {
  const watcherId = kind === 'objective' ? 'atlas-objective' : 'atlas-review'
  const ownerFence = {
    executionHostId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceKey: `local::${worktreeId}`,
    revision: 1
  } satisfies WatcherFleetEntry['ownerFence']
  const createdAtMs = observedAt - 45 * 60_000
  return {
    target: { watcherId, connectionId: null, pairingRevision: null },
    ownerFence,
    observedAtMs: observedAt,
    contact: 'live',
    readOnlyReason: null,
    capabilityNotes: [],
    paused: false,
    workflowPhase: kind === 'objective' ? 'implementing' : 'reviewing',
    workspace: { label: 'Atlas / Review export', kind: 'git', branch: reviewContract.branch },
    entry: {
      name: kind === 'objective' ? 'CSV export objective' : 'Atlas export review #42',
      enrollment: {
        watcherId,
        kind,
        repoId,
        worktreeId,
        workspaceKey: ownerFence.workspaceKey,
        workspacePath: repoPath,
        executionHostId: ownerFence.executionHostId,
        schedulerOwner: ownerFence.schedulerOwner,
        enabled: true,
        paused: false,
        commandRevision: 1,
        capabilities:
          kind === 'objective'
            ? objectiveCapabilityModes(objectiveContract.landingBar)
            : { updateBranch: 'off', resolveConflicts: 'off', fixChecks: 'off', merge: 'gated' },
        budget,
        kindPayload: kind === 'objective' ? objectiveContract : reviewContract,
        coordinatorIdentity: { handle: 'atlas-coordinator', paneKey: 'atlas-coordinator-pane' },
        orchestrationRunId: null,
        createdAtMs,
        terminalAtMs: null
      },
      status: {
        watcherId,
        enabled: true,
        state: kind === 'objective' ? 'acting' : 'watching',
        phase: kind === 'objective' ? 'implementing' : 'reviewing',
        reason: null,
        parkReason: null,
        budget: usage,
        startedAtMs: createdAtMs,
        lastSuccessfulTickAtMs: observedAt - 30_000,
        nextPulseAtMs: observedAt + 30_000
      }
    }
  }
}

export const worker: WatcherWorker = {
  dispatchId: 'atlas-dispatch',
  task: 'Verify export compatibility',
  dispatchedAtMs: observedAt - 60_000,
  lastContactAtMs: null,
  liveness: 'live',
  reason: null,
  question: { messageId: 'export-question', body: 'Should the CSV include column headers?' }
}

const event = {
  origin: 'owner',
  class: 'fact',
  atMs: observedAt - 60_000
} satisfies Pick<AttemptEntry, 'origin' | 'class' | 'atMs'>

export const escalation: EscalationEntry = {
  ...event,
  eventId: 'atlas-approval-event',
  watcherId: 'atlas-review',
  kind: 'escalation',
  escalationId: 'atlas-merge-approval',
  escalationKind: 'awaiting-approval',
  status: 'open',
  foldCount: 2,
  approvalScope: {
    actionKind: 'merge',
    contentIdentity: 'atlas-review-head',
    evidenceKey: 'checks-green'
  },
  reason: 'Required checks passed; merge is gated.'
}

export const attempt: AttemptEntry = {
  ...event,
  eventId: 'atlas-attempt-event',
  watcherId: 'atlas-review',
  kind: 'attempt',
  attemptId: 'atlas-check',
  fingerprint: 'atlas-check-fingerprint',
  state: 'settled',
  action: {
    kind: 'rerun-check',
    capability: 'fixChecks',
    visibility: 'external',
    contentIdentity: 'atlas-review-head',
    evidenceKey: 'ci-export'
  },
  reason: 'Export compatibility check rerun after the branch update.'
}

export const requirements: ObjectiveDetailRequirements = {
  version: 1,
  mode: 'enforced',
  status: 'approved',
  approvedRevision: 1,
  planRevision: 2,
  sourceDigest: 'atlas-brief-v1',
  sourceChanged: false,
  complete: false,
  uncoveredIds: ['R2'],
  outdatedIds: [],
  pending: null,
  requirements: [
    {
      id: 'R1',
      kind: 'deliver',
      required: true,
      digest: 'atlas-csv',
      excerpt: 'CSV export includes column headers.',
      verification: 'Inspect the exported header row.',
      source: {
        kind: 'brief',
        sourceId: 'atlas-brief',
        itemId: 'csv',
        revision: '1',
        range: { startLine: 1, endLine: 1 },
        digest: 'atlas-brief-v1',
        itemDigest: 'atlas-csv'
      },
      coverage: 'planned',
      taskKeys: ['csv-export']
    },
    {
      id: 'R2',
      kind: 'preserve',
      required: true,
      digest: 'atlas-json',
      excerpt: 'Keep existing JSON exports compatible.',
      verification: null,
      source: {
        kind: 'brief',
        sourceId: 'atlas-brief',
        itemId: 'json',
        revision: '1',
        range: { startLine: 2, endLine: 2 },
        digest: 'atlas-brief-v1',
        itemDigest: 'atlas-json'
      },
      coverage: 'uncovered',
      taskKeys: []
    }
  ]
}

export const requirementsVerification: NonNullable<ObjectiveDetailRequirements['verification']> = {
  version: 1,
  approvedRevision: 1,
  asOfMs: observedAt,
  requirements: requirements.requirements.map((requirement) => ({
    ...unverifiedRequirementEntry(requirement),
    verdict: requirement.id === 'R1' ? 'met' : 'unverified',
    recorded: 'met',
    applicability: requirement.id === 'R1' ? 'applies' : 'stale',
    reasons: requirement.id === 'R1' ? [] : ['content_changed'],
    evidenceId: `review-${requirement.id}`,
    inputDigest: 'atlas-export-content',
    verifiedAtMs: observedAt - 60_000
  }))
}

export const objective: ObjectiveDetail = {
  contract: objectiveContract,
  asOfMs: observedAt,
  requirements,
  revisions: [
    {
      id: 'atlas-plan-1',
      number: 1,
      status: 'superseded',
      digest: 'atlas-plan-digest-1',
      createdAtMs: observedAt - 120_000,
      approvedAtMs: null,
      nodeCount: 0
    },
    {
      id: 'atlas-plan-2',
      number: 2,
      status: 'draft',
      digest: 'atlas-plan-digest-2',
      createdAtMs: observedAt - 60_000,
      approvedAtMs: null,
      nodeCount: 1
    }
  ],
  nodes: [
    {
      revisionId: 'atlas-plan-2',
      taskKey: 'csv-export',
      title: 'Add the CSV serializer',
      orchestrationTaskId: null,
      dispatchId: null,
      state: 'awaiting-approval',
      criteria: [
        {
          id: 'csv-headers',
          body: 'The first row names every exported column.',
          shellCheckable: false,
          lastCheck: null,
          lastReview: null
        }
      ]
    }
  ],
  verdicts: [],
  landing: []
}

export function fixtureApi(row: WatcherFleetEntry): HeimdallApi {
  return {
    fleet: async () => ({ entries: [row], generatedAtMs: observedAt }),
    detail: async (target) => ({
      watcher: row,
      ledger: { watcherId: target.watcherId, entries: [] },
      traces: [],
      workers: []
    }),
    command: async () => ({
      status: 'refused',
      reason: 'unsupported-capability',
      detail: 'This preview does not send commands to an owner.'
    }),
    enroll: async () => {
      throw new Error('Enrollment is not enabled for this fixture.')
    },
    debugReport: async (target) => ({ watcherId: target.watcherId }),
    onFleetChanged: () => () => {},
    objectiveDetail: async () => objective
  }
}

type StorePatch = Partial<AppState>

export function installAutomationFixture(
  patch: StorePatch,
  api: HeimdallApi | null,
  allowDebugCopy = false
): () => void {
  const state = useAppStore.getState()
  const previous = Object.fromEntries(
    Object.keys(patch).map((key) => [key, Object.getOwnPropertyDescriptor(state, key)?.value])
  )
  const descriptor = Object.getOwnPropertyDescriptor(window, 'api')
  const existingApi = window.api
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ...existingApi,
      heimdall: api ?? undefined,
      ...(allowDebugCopy
        ? {
            ui: {
              ...existingApi?.ui,
              writeClipboardText: async (text: string) => {
                if (!text.includes('atlas-review') && !text.includes('atlas-objective')) {
                  throw new Error('Only fixture reports can be copied in this preview.')
                }
              }
            }
          }
        : {})
    }
  })
  useAppStore.setState(patch)
  return () => {
    useAppStore.setState(previous)
    if (descriptor) {
      Object.defineProperty(window, 'api', descriptor)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
}

export function useAutomationFixture(install: () => () => void): boolean {
  const [activeInstall, setActiveInstall] = useState<(() => () => void) | null>(null)
  useEffect(() => {
    const restore = install()
    setActiveInstall(() => install)
    return restore
  }, [install])
  return activeInstall === install
}
