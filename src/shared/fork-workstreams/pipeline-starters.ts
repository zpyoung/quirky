import { parseDocument } from 'yaml'
import type { PipelineStarterKind } from './workstream-pipeline-types'

const FEATURE_IMPLEMENT_REVIEW_YAML = `    prompt: |
      Implement the approved tech spec. Add tests and commit where applicable.
      Follow the workspace's verification policy. Report the scoped checks you ran and their results,
      or say what was not run and why. Include CI links and the revision checked when available.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: approval`

// Keep the previous stock definition recognizable for saved templates and run snapshots.
const LEGACY_FEATURE_IMPLEMENT_YAML = `    prompt: Implement the approved tech spec with tests and commit your changes.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: evidence
      check: tests-pass
      command: pnpm test
      timeoutSeconds: 600
      attempts: 3`

const FEATURE_TECH_SPEC_YAML = `    prompt: |
      For work: Write tech.md from logic.md covering architecture, contracts, and test strategy.
      For fix: Revise tech.md to address the review findings.
      For work or fix in Git: Commit tech.md and any related changes before requesting review.
      For check: Review the spec without editing it, then record your verdict.`

const LEGACY_FEATURE_TECH_SPEC_YAML =
  '    prompt: Write tech.md from logic.md covering architecture, contracts, and test strategy.'

function featureStarterYaml(implementation: string, techSpec: string): string {
  return `# Standard feature delivery pipeline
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
${techSpec}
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

  - id: implement
    name: Implement
    skill: null
${implementation}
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

  - id: review
    name: Review
    skill: null
    prompt: null
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: reviewer
    rounds:
      mode: check-then-fix
      max: 3
      stopOnNoProgress: true
      check:
        cast:
          primary:
            kind: rule
            rule: different-family
          fallbacks: []
        skill: null
        prompt: Review the diff for bugs, regressions, and missing tests, then record a pass or fail verdict.
      fix:
        cast: null
        skill: null
        prompt: Address the review findings, add tests where needed, and commit fixes.
        continueSession: true
    inputs: []
    outputs: []
    handoffTemplate: |
      - Verdict summary and any remaining low-severity notes
    handoffApproval: false
    skipConditions: []
    required: true
    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2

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
}

export const FEATURE_STARTER_YAML = featureStarterYaml(
  FEATURE_IMPLEMENT_REVIEW_YAML,
  FEATURE_TECH_SPEC_YAML
)
export const LEGACY_FEATURE_STARTER_YAML = featureStarterYaml(
  LEGACY_FEATURE_IMPLEMENT_YAML,
  LEGACY_FEATURE_TECH_SPEC_YAML
)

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

  - id: review
    name: Review
    skill: null
    prompt: null
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: reviewer
    rounds:
      mode: check-then-fix
      max: 3
      stopOnNoProgress: true
      check:
        cast:
          primary:
            kind: rule
            rule: different-family
          fallbacks: []
        skill: null
        prompt: Review the fix for correctness, edge cases, and test coverage, then record a pass or fail verdict.
      fix:
        cast: null
        skill: null
        prompt: Address the review findings and commit fixes.
        continueSession: true
    inputs: []
    outputs: []
    handoffTemplate: |
      - Verdict summary and any remaining low-severity notes
    handoffApproval: false
    skipConditions: []
    required: true
    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2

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
