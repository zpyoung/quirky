export type StarterKind = 'feature' | 'bug-fix' | 'blank'

const SIMPLIFY_STAGE_YAML = `  - id: simplify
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
      relaunches: 2`

export const FEATURE_STARTER_YAML = `# Standard feature delivery pipeline
id: feature
name: Feature
description: Discovery, tech spec, implement, simplify, review, and open a draft PR.
defaultFor:
  - task
stages:
  - id: discovery
    name: Discovery
    skill: null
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
      - stageId: discovery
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
    prompt: Implement the approved tech spec with tests and commit your changes.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: evidence
      check: tests-pass
      timeoutSeconds: 600
      attempts: 3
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

${SIMPLIFY_STAGE_YAML}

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
      softMinutes: 20
      hardMinutes: 45
      idleMinutes: 10
      noProgressMinutes: 15
      relaunches: 2

  - id: fix
    name: Fix
    skill: null
    prompt: Fix the root cause so the reproduction test passes while still failing against the base commit.
    interactive: false
    cast: null
    continueSession: true
    gate:
      kind: evidence
      check: fails-at-base-passes-now
      timeoutSeconds: 600
      attempts: 3
    rounds: null
    inputs: []
    outputs: []
    handoffTemplate: |
      - Summary of root cause and fix
      - Verification results
    handoffApproval: false
    skipConditions: []
    required: true
    limits:
      softMinutes: 30
      hardMinutes: 60
      idleMinutes: 10
      noProgressMinutes: 20
      relaunches: 2

${SIMPLIFY_STAGE_YAML}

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
        prompt: Verify the fix, locked reproduction test, and regression coverage.
      fix:
        cast: null
        skill: null
        prompt: Address review findings and keep the reproduction test intact.
        continueSession: true
    inputs: []
    outputs: []
    handoffTemplate: null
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
    prompt: Open a draft PR or MR for each changed repository.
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

export function blankStarterYaml(id: string, name: string): string {
  return `# Custom pipeline
id: ${id}
name: ${name}
description: ''
defaultFor: []
stages:
  - id: work
    name: Work
    skill: null
    prompt: Complete the requested change and summarize your verification.
    interactive: false
    cast: null
    continueSession: false
    gate:
      kind: approval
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
}

export const INITIAL_STARTERS: readonly { id: string; yaml: string }[] = [
  { id: 'feature', yaml: FEATURE_STARTER_YAML },
  { id: 'bug-fix', yaml: BUG_FIX_STARTER_YAML }
]
