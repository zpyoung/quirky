import { parseDocument } from 'yaml'
import type { PipelineStarterKind } from './workstream-pipeline-types'

const SDD_LENSES = [
  {
    id: 'correctness',
    name: 'Correctness and logic',
    idPrefix: 'COR',
    prompt:
      'Review for bugs, logic errors, regressions, and missing or weak tests. Cite file and line for every finding.'
  },
  {
    id: 'spec-compliance',
    name: 'Spec compliance',
    idPrefix: 'SPC',
    prompt:
      'Check that the change builds what was asked. Every requirement and acceptance item must be met, and nothing outside the request was added.'
  },
  {
    id: 'security-failure-modes',
    name: 'Security and failure modes',
    idPrefix: 'SEC',
    prompt:
      'Review for security issues, unsafe input handling, and failure modes such as errors, timeouts, partial failure, and concurrency.'
  }
] as const

/** The three SDD lenses as YAML list items nested `indent` spaces deep. */
function sddLensesYaml(indent: number): string {
  const pad = ' '.repeat(indent)
  return SDD_LENSES.map(
    (lens) =>
      `${pad}- id: ${lens.id}\n${pad}  name: ${lens.name}\n${pad}  skill: null\n${pad}  prompt: ${lens.prompt}\n${pad}  cast: null\n${pad}  idPrefix: ${lens.idPrefix}`
  ).join('\n')
}

const STAGE_LIMITS_YAML = `    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2`

function reviewStageYaml(): string {
  return `  - id: review
    name: Review
    kind: review
    skill: null
    prompt: null
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: orchestrator
    rounds: null
    inputs: []
    outputs: []
    handoffTemplate: |
      - Verdict summary and any remaining low-severity notes
    handoffApproval: false
    skipConditions: []
    required: true
${STAGE_LIMITS_YAML}
    review:
      lenses:
${sddLensesYaml(8)}
      threshold: LOW
      roundCap: 5
      closureRounds: true
      entryGate:
        command: pnpm test
        ci: null
        timeoutSeconds: 600
      fixers:
        cast: null
        width: 4
`
}

function implementStageYaml(): string {
  return `  - id: implement
    name: Implement
    kind: task-graph
    skill: null
    prompt: Implement the approved tech spec as a task graph with tests.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: orchestrator
    rounds: null
    inputs:
      - stageId: tech-spec
        output: tech
    outputs: []
    handoffTemplate: |
      - Summary of changes and commits
      - Tests run and results
    handoffApproval: false
    skipConditions: []
    required: false
${STAGE_LIMITS_YAML}
    taskGraph:
      width: 4
      requireGraphApproval: false
      implementerCast: null
      gate:
        build: null
        targetedTest: null
        testGlob: null
        fullSuite:
          command: pnpm test
          ci: null
          timeoutSeconds: 600
        mergeGateCi: null
        timeoutSeconds: 600
      checkpoints:
        enabled: true
        maxOpen: 2
        lenses:
${sddLensesYaml(10)}
`
}

export const FEATURE_STARTER_YAML = `# Standard feature delivery pipeline
id: feature
name: Feature
description: Brainstorm, tech spec, implement, simplify, review, and open a draft PR.
defaultFor:
  - task
stages:
  - id: brainstorm
    name: Brainstorm
    skill: brainstorming
    prompt: Explore requirements and design with the user and write logic.md.
    interactive: true
    cast: null
    continueSession: false
    gate:
      kind: approval
    rounds: null
    inputs: []
    outputs:
      - key: logic
        path: logic.md
    handoffTemplate: |
      - Summary of agreed scope and behavior
      - Open questions resolved
    handoffApproval: false
    skipConditions: []
    required: false
    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2

  - id: tech-spec
    name: Tech spec
    skill: null
    prompt: Write tech.md from logic.md covering architecture, contracts, and test strategy.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: reviewer
    rounds: null
    inputs:
      - stageId: brainstorm
        output: logic
    outputs:
      - key: tech
        path: tech.md
    handoffTemplate: |
      - Architecture and file plan
      - Key edge cases and test plan
    handoffApproval: true
    skipConditions: []
    required: false
    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2

${implementStageYaml()}
  - id: simplify
    name: Simplify
    skill: null
    prompt: null
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: orchestrator
    rounds:
      mode: single-agent
      max: 2
      stopOnNoProgress: true
      agent:
        cast: null
        skill: null
        prompt: Review the changed code for clarity, duplication, and dead code, then simplify and re-verify tests.
    inputs: []
    outputs: []
    handoffTemplate: |
      - Simplifications applied or why none were needed
    handoffApproval: false
    skipConditions:
      - kind: diff-lines-lt
        lines: 20
    required: false
    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2

${reviewStageYaml()}
  - id: draft-pr
    name: Draft PR
    skill: null
    prompt: Merge suffixed worker branches into the shared branch and open a draft PR or MR for each changed repo.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: evidence
      check: draft-pr-open
      timeoutSeconds: 120
      attempts: 3
    rounds: null
    inputs: []
    outputs: []
    handoffTemplate: null
    handoffApproval: false
    skipConditions: []
    required: false
    limits:
      softMinutes: 15
      hardMinutes: 30
      idleMinutes: 10
      noProgressMinutes: 15
      relaunches: 2
`

export const BUG_FIX_STARTER_YAML = `# Standard bug-fix pipeline
id: bug-fix
name: Bug fix
description: Reproduce with a failing test, fix it, simplify, review, and open a draft PR.
defaultFor:
  - bug
stages:
  - id: reproduce
    name: Reproduce
    skill: null
    prompt: Write a minimal reproduction test that fails on the current codebase and declare it in your handoff.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: evidence
      check: test-fails-now
      timeoutSeconds: 600
      attempts: 3
    rounds: null
    inputs: []
    outputs: []
    handoffTemplate: |
      - Root cause hypothesis
      - Failing reproduction test file and command
    handoffApproval: false
    skipConditions: []
    required: true
    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2

  - id: fix
    name: Fix
    skill: null
    prompt: Fix the root cause so the locked reproduction test fails at the starting commit and passes now.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: evidence
      check: fails-at-base-passes-now
      timeoutSeconds: 600
      attempts: 3
    rounds: null
    inputs: []
    outputs: []
    handoffTemplate: |
      - Root cause and fix summary
      - Verification results
    handoffApproval: false
    skipConditions: []
    required: false
    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2

  - id: simplify
    name: Simplify
    skill: null
    prompt: null
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: orchestrator
    rounds:
      mode: single-agent
      max: 2
      stopOnNoProgress: true
      agent:
        cast: null
        skill: null
        prompt: Review the changed code for clarity and minimal diff, then simplify and re-verify tests.
    inputs: []
    outputs: []
    handoffTemplate: |
      - Simplifications applied or why none were needed
    handoffApproval: false
    skipConditions:
      - kind: diff-lines-lt
        lines: 20
    required: false
    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2

${reviewStageYaml()}
  - id: draft-pr
    name: Draft PR
    skill: null
    prompt: Merge suffixed worker branches into the shared branch and open a draft PR or MR for each changed repo.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: evidence
      check: draft-pr-open
      timeoutSeconds: 120
      attempts: 3
    rounds: null
    inputs: []
    outputs: []
    handoffTemplate: null
    handoffApproval: false
    skipConditions: []
    required: false
    limits:
      softMinutes: 15
      hardMinutes: 30
      idleMinutes: 10
      noProgressMinutes: 15
      relaunches: 2
`

export const BLANK_STARTER_YAML = `# Custom pipeline
id: custom
name: Custom
description: ""
defaultFor: []
stages:
  - id: work
    name: Work
    skill: null
    prompt: Complete the task and summarize the result in your handoff.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: orchestrator
    rounds: null
    inputs: []
    outputs: []
    handoffTemplate: null
    handoffApproval: false
    skipConditions: []
    required: false
    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2
`

export function starterYamlFor(starter: PipelineStarterKind, id: string, name: string): string {
  const baseYaml =
    starter === 'feature'
      ? FEATURE_STARTER_YAML
      : starter === 'bug-fix'
        ? BUG_FIX_STARTER_YAML
        : BLANK_STARTER_YAML

  const doc = parseDocument(baseYaml)
  doc.setIn(['id'], id)
  doc.setIn(['name'], name)
  if ((starter === 'feature' && id !== 'feature') || (starter === 'bug-fix' && id !== 'bug-fix')) {
    doc.setIn(['defaultFor'], [])
  }
  return doc.toString()
}
