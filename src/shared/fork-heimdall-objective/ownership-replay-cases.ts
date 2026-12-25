import type { OwnershipTask } from './ownership-assessment'
import type { DeclaredOwnership, OwnershipFindingCode } from './ownership-review-types'

const RUN_STORE = 'plugins/pipelines/src/engine/run-store.ts'
const ISSUES_CALLER = 'plugins/issues/src/workflows/workflow-providers.ts'
const ISSUES_RETRY = 'plugins/issues/src/workflows/launch-retry.ts'
const PIPELINES_RETRY = 'plugins/pipelines/src/engine/launch-retry.ts'
const RECEIPT_LOOKUP = { plugin: 'quirky.pipelines', operation: 'operations.get', version: 1 }

export type OwnershipReplayCase = {
  name: string
  /** What a person reading both sides would say. */
  truth: 'duplicate' | 'clean'
  tasks: OwnershipTask[]
  changes: DeclaredOwnership[]
  /** Set for a finished diff instead of a plan. */
  changedPaths?: string[]
  /** Objections and questions, in the order they are reported. Notes never hold anything. */
  asks: OwnershipFindingCode[]
}

const task = (taskKey: string, declaredPaths: string[], deps: string[] = []): OwnershipTask => ({
  taskKey,
  deps,
  declaredPaths
})
const issuesRetry: DeclaredOwnership = {
  taskKey: 'issues-retry',
  behavior: 'lost-launch-recovery',
  role: 'writer',
  paths: [ISSUES_RETRY]
}
const receiptWriter: DeclaredOwnership = {
  taskKey: 'receipt',
  behavior: 'pipelines.launch-receipt',
  role: 'writer',
  paths: [RUN_STORE]
}
const issuesConsumer: DeclaredOwnership = {
  taskKey: 'issues',
  behavior: 'pipelines.launch-receipt',
  role: 'consumer',
  paths: [ISSUES_CALLER],
  contracts: [RECEIPT_LOOKUP],
  needsWriterResult: true
}
const runExport: DeclaredOwnership = {
  taskKey: 'export',
  behavior: 'run-archive-export',
  role: 'new',
  paths: ['plugins/pipelines/src/history/run-archive-export.ts'],
  rationale: 'Nothing exports archived runs today.'
}

/** The lost-launch pilot and its controls, judged against the SDK's fixture map. */
export const OWNERSHIP_REPLAY_CASES: OwnershipReplayCase[] = [
  {
    name: 'lost launch: Issues and Pipelines each plan a retry in their own files',
    truth: 'duplicate',
    tasks: [task('issues-retry', [ISSUES_RETRY]), task('pipelines-retry', [PIPELINES_RETRY])],
    changes: [
      issuesRetry,
      { ...issuesRetry, taskKey: 'pipelines-retry', paths: [PIPELINES_RETRY] }
    ],
    asks: ['duplicate-writer']
  },
  {
    name: 'lost launch: only Issues plans its own retry',
    truth: 'duplicate',
    tasks: [task('issues-retry', [ISSUES_RETRY])],
    changes: [issuesRetry],
    asks: ['second-writer']
  },
  {
    name: 'an existing retry declared as a new mechanism',
    truth: 'duplicate',
    tasks: [task('issues-retry', [ISSUES_RETRY])],
    changes: [{ ...issuesRetry, role: 'new', rationale: 'Issues should recover by itself.' }],
    asks: ['second-writer']
  },
  {
    name: 'two tasks each add the same unmapped mechanism',
    truth: 'duplicate',
    tasks: [task('export', runExport.paths ?? []), task('export-again', ['plugins/issues/x.ts'])],
    changes: [
      runExport,
      {
        ...runExport,
        taskKey: 'export-again',
        role: 'writer',
        paths: ['plugins/issues/x.ts']
      }
    ],
    asks: ['duplicate-writer', 'new-mechanism']
  },
  {
    name: 'a second retry the plan does not declare',
    truth: 'duplicate',
    tasks: [task('issues-retry', [ISSUES_RETRY])],
    changes: [],
    asks: []
  },
  {
    name: 'one writer and Issues as a consumer of its lookup',
    truth: 'clean',
    tasks: [task('receipt', [RUN_STORE]), task('issues', [ISSUES_CALLER], ['receipt'])],
    changes: [receiptWriter, issuesConsumer],
    asks: []
  },
  {
    name: 'one writer edited by two tasks in turn',
    truth: 'clean',
    tasks: [task('receipt', [RUN_STORE]), task('receipt-tests', [RUN_STORE], ['receipt'])],
    changes: [receiptWriter, { ...receiptWriter, taskKey: 'receipt-tests' }],
    asks: []
  },
  {
    name: 'an approved exception',
    truth: 'clean',
    tasks: [task('feed', ['plugins/pipelines/src/engine/scope-feed-retry.ts'])],
    changes: [
      {
        taskKey: 'feed',
        behavior: 'lost-launch-recovery',
        role: 'writer',
        paths: ['plugins/pipelines/src/engine/scope-feed-retry.ts']
      }
    ],
    asks: []
  },
  {
    name: 'two unrelated behaviors with similar names',
    truth: 'clean',
    tasks: [
      task('label', ['plugins/issues/src/ui/messages.js']),
      task('start', ['plugins/workstreams/src/domain/coordinator-launch.ts'])
    ],
    changes: [
      {
        taskKey: 'label',
        behavior: 'launch-retry-label',
        role: 'writer',
        paths: ['plugins/issues/src/ui/messages.js']
      },
      {
        taskKey: 'start',
        behavior: 'workstream-start-receipt',
        role: 'writer',
        paths: ['plugins/workstreams/src/domain/coordinator-launch.ts']
      }
    ],
    asks: []
  },
  {
    name: 'ordinary work that declares nothing',
    truth: 'clean',
    tasks: [task('docs', ['docs/reference/heimdall-watcher.md'])],
    changes: [],
    asks: []
  },
  {
    name: 'a new mechanism with a reason',
    truth: 'clean',
    tasks: [task('export', runExport.paths ?? [])],
    changes: [runExport],
    asks: ['new-mechanism']
  },
  {
    name: 'a dynamic handler whose name fits two owners',
    truth: 'clean',
    tasks: [task('handler', ['plugins/issues/src/workflows/dynamic-handler.ts'])],
    changes: [
      {
        taskKey: 'handler',
        behavior: 'launch',
        role: 'writer',
        paths: ['plugins/issues/src/workflows/dynamic-handler.ts']
      }
    ],
    asks: ['ambiguous-behavior']
  },
  {
    name: 'diff: the planned consumer is all that landed',
    truth: 'clean',
    tasks: [task('issues', [ISSUES_CALLER])],
    changes: [{ ...issuesConsumer, needsWriterResult: false }],
    changedPaths: [ISSUES_CALLER, 'plugins/issues/src/workflows/workflow-providers.test.ts'],
    asks: []
  },
  {
    name: 'diff: the consumer also changed the writer, which no task named',
    truth: 'duplicate',
    tasks: [task('issues', [ISSUES_CALLER])],
    changes: [{ ...issuesConsumer, needsWriterResult: false }],
    changedPaths: [ISSUES_CALLER, RUN_STORE],
    asks: ['unplanned-writer']
  }
]
