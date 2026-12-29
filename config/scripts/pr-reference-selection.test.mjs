import { describe, expect, it } from 'vitest'
import { buildUnitDependencyGraph } from './ci-unit-dependency-graph.mjs'
import { planUnitSelection } from './ci-unit-selection.mjs'
import { classifyPrJobs } from './pr-code-change-scope.mjs'

// Deduplicated failing file identities that were also edited in the tested merge diffs.
// Replay just that part of each diff, not the old suite, artifacts, or unrelated edits.
const editedFailures = [
  'src/cli/handlers/observe.test.ts',
  'src/main/fork-loops/loop-trajectory-controls.test.ts',
  'src/main/native-chat/check-plan/check-plan-service.test.ts',
  'src/main/native-chat/turn-review/candidate-checkpoints/pi-candidate-checkpoints.test.ts',
  'src/main/pi/rpc-progress-recovery.test.ts',
  'src/main/pi/rpc-session-adapter.test.ts',
  'src/main/pi/rpc-session-progress.test.ts',
  'src/main/plugins/plugin-chat-restricted.test.ts',
  'src/main/plugins/plugin-project-activity.test.ts',
  'src/main/plugins/plugin-session-cancel-turn.test.ts',
  'src/main/runtime/rpc/methods/trace-observation.test.ts',
  'src/main/trace-observation/observed-journal-host-path.test.ts',
  'src/main/trace-observation/observed-journal-traces.test.ts',
  'src/main/trace-observation/trace-observation-service.test.ts',
  'src/main/trajectory-history/trajectory-history-observe-sqlite.test.ts',
  'src/renderer/src/app-shell/app-command-tab-handlers.test.ts',
  'src/renderer/src/components/chat-plugin/pi-bolt-trajectory-inspector.test.tsx',
  'src/renderer/src/components/chat/candidate-checkpoints/CandidateCheckpointsDialog.test.tsx',
  'src/renderer/src/components/chat/composer/route-shortcuts-storage.test.ts',
  'src/renderer/src/components/right-sidebar/SourceControlAgentActionDialog.test.tsx',
  'tests/e2e/evaluations-loops.unit.test.ts',
  'tests/e2e/pipeline-library-panel.unit.test.ts',
  'tests/e2e/pipeline-proof-approvals.unit.test.ts'
]
const serverProcess = 'config/scripts/pi-bolt-probe/server-process-questions.test.mjs'
const draftAdmission = 'config/scripts/ci-draft-pr-admission.test.mjs'
const workflowContracts = [
  'config/scripts/ci-background-steps.test.mjs',
  'config/scripts/ci-closed-pr-cancellation.test.mjs',
  draftAdmission,
  'config/scripts/ci-pr-concurrency-keys.test.mjs',
  'config/scripts/pr-aggregate-gate.test.mjs',
  'config/scripts/pr-ready-check-gate.test.mjs'
]
const files = [...editedFailures, ...workflowContracts, serverProcess].sort()
const sources = new Map(files.map((file) => [file, "import { it } from 'vitest'"]))
const graph = { ...buildUnitDependencyGraph(sources), files: new Set(sources.keys()) }

function replay(changed) {
  return planUnitSelection({
    files,
    changed,
    graph,
    timings: {},
    event: { pull_request: { draft: false } },
    mode: 'selected'
  })
}

describe('historical PR gate selection', () => {
  it.each(editedFailures)('runs edited failing file %s without running the whole suite', (file) => {
    expect(replay([file])).toMatchObject({ mode: 'selected', executionFiles: [file] })
  })

  it('runs the unchanged draft admission reader for the new #1771 workflows', () => {
    const changed = [
      '.github/workflows/storybook-review-comment.yml',
      '.github/workflows/storybook-review.yml'
    ]
    expect(classifyPrJobs(changed).test).toBe(true)
    expect(replay(changed)).toMatchObject({
      mode: 'selected',
      executionFiles: workflowContracts,
      workflowContracts
    })
  })

  it('keeps project typechecking for the #1772 configuration changes', () => {
    // The run failed with TS5097 in plugin code outside the edited paths.
    expect(
      classifyPrJobs(['config/storybook/tsconfig.json', 'config/tsconfig.tc.web.json'])
    ).toMatchObject({ static_analysis: true, typecheck: true })
  })

  it.each([
    ['#1746', 'tests/e2e/evaluations-loops.unit.test.ts'],
    ['#1759', '.github/workflows/plugin-kit.yml']
  ])('omits the unrelated server-process failure from %s', (_pr, changed) => {
    const plan = replay([changed])
    expect(plan.mode).toBe('selected')
    expect(plan.executionFiles).not.toContain(serverProcess)
  })
})
