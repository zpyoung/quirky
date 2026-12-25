import { describe, expect, it } from 'vitest'
import type { PipelineDefinition, PipelineLibraryEntry, PipelineStage } from './pipeline-selection'
import { WORKFLOW_STARTERS } from './workflow-starters'
import type { WorkflowDefinition, WorkflowProblem } from './workflow-types'
import { validateWorkflow, type WorkflowValidationContext } from './workflow-validation'
import {
  applyWorkflowPatchToYaml,
  locateWorkflowProblems,
  parseWorkflowYaml,
  serializeWorkflow
} from './workflow-yaml'

const MOCK_YAML = `id: hot-bugs
name: Hot bugs → fix → test follow-up
claims_issue: true
approval: ask            # default for start-work steps
max_active: 2            # active work only; waits don't count
trigger:
  type: issue
  match: { kind: [bug], priority: [high, urgent], location: "src/main/**" }
  accept_automation_filed: false
start: needs-design
steps:
  needs-design:
    condition: { labels_any: [needs-design] }
    yes: ask-for-design
    no: fix
  ask-for-design:
    issue_action: { comment: "Needs design before auto-fix" }
    next: end
  fix:
    action: worktree_run       # Done/Failed fire when the pipeline ends
    pipeline: bug-fix
    repo: quirky
    done: announce-pr
    failed: comment-failure
  announce-pr:
    issue_action: { comment: "Draft PR {{run.pr}} is up" }
    next: wait-merge
  wait-merge:
    wait: { for: pr_merged, timeout: 14d }
    met: file-follow-up
    not_met: tell-me-timeout   # timed out, PR closed unmerged, or no PR
  file-follow-up:
    issue_action: { file: { kind: test_gap, title: "Regression test for {{issue.id}}" } }
    next: end
  comment-failure:
    issue_action: { comment: "Automated fix failed: {{step.error}}" }
    next: tell-me
  tell-me:
    notify: { to: [desktop, mobile] }
    next: end
  tell-me-timeout:
    notify: { to: [desktop], text: "PR for {{issue.id}} never merged" }
    next: end
`

const MOCK_COMMENTS = [
  '# default for start-work steps',
  "# active work only; waits don't count",
  '# Done/Failed fire when the pipeline ends',
  '# timed out, PR closed unmerged, or no PR'
]

function stage(gate: PipelineStage['gate']): PipelineStage {
  return {
    id: 'stage-1',
    name: 'Stage 1',
    skill: null,
    prompt: null,
    interactive: false,
    cast: null,
    continueSession: false,
    gate,
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: {}
  }
}

function pipelineEntry(
  id: string,
  gate: PipelineStage['gate'] = {
    kind: 'evidence',
    check: 'tests-pass',
    command: 'pnpm test',
    timeoutSeconds: 60,
    attempts: 1
  },
  overrides: Partial<PipelineLibraryEntry> = {}
): PipelineLibraryEntry {
  const definition: PipelineDefinition = {
    id,
    name: id,
    description: '',
    defaultFor: [],
    stages: [stage(gate)]
  }
  return {
    id,
    filePath: `/tmp/${id}.yaml`,
    rawYaml: '',
    valid: true,
    definition,
    issues: [],
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides
  }
}

function context(overrides: Partial<WorkflowValidationContext> = {}): WorkflowValidationContext {
  return {
    isFolderProject: false,
    pipelines: [pipelineEntry('bug-fix')],
    repoIds: ['quirky'],
    workstreams: [{ id: 'ws-1' }],
    bots: [{ id: 'scout' }],
    botsAvailable: true,
    ...overrides
  }
}

function workflowYaml(
  steps: string,
  options: { claimsIssue?: boolean; start?: string } = {}
): string {
  return `id: demo
name: Demo
claims_issue: ${options.claimsIssue ?? true}
approval: ask
max_active: 1
trigger:
  type: issue
  match: { kind: [bug] }
  accept_automation_filed: false
start: ${options.start ?? 'a'}
steps:
${steps}`
}

const COMMENT_STEP = `  a:
    issue_action: { comment: hi }
    next: end
`

function lineOf(raw: string, needle: string): number {
  return raw.split('\n').findIndex((line) => line.includes(needle)) + 1
}

function definitionOf(raw: string, id = 'demo'): WorkflowDefinition {
  const { definition, problems } = parseWorkflowYaml(id, raw)
  if (!definition) {
    throw new Error(`expected a definition, got ${JSON.stringify(problems)}`)
  }
  return definition
}

function validationProblems(
  raw: string,
  validationContext: WorkflowValidationContext = context()
): WorkflowProblem[] {
  return locateWorkflowProblems(raw, validateWorkflow(definitionOf(raw), validationContext))
}

describe('the mock workflow', () => {
  it('parses without problems into the definition the mock describes', () => {
    const { definition, problems } = parseWorkflowYaml('hot-bugs', MOCK_YAML)
    expect(problems).toEqual([])
    expect(definition).toMatchObject({
      id: 'hot-bugs',
      claimsIssue: true,
      approval: 'ask',
      maxActive: 2,
      start: 'needs-design',
      trigger: {
        type: 'issue',
        match: { kind: ['bug'], priority: ['high', 'urgent'], location: 'src/main/**' },
        acceptAutomationFiled: false
      }
    })
    expect(Object.keys(definition?.steps ?? {})).toHaveLength(9)
    expect(definition?.steps.fix).toEqual({
      type: 'action',
      action: 'worktree_run',
      pipeline: 'bug-fix',
      repo: 'quirky',
      done: 'announce-pr',
      failed: 'comment-failure'
    })
    expect(definition?.steps['wait-merge']).toEqual({
      type: 'wait',
      for: 'pr_merged',
      timeout: '14d',
      met: 'file-follow-up',
      notMet: 'tell-me-timeout'
    })
  })

  it('passes validation against a host that has its pipeline and repo', () => {
    expect(validateWorkflow(definitionOf(MOCK_YAML, 'hot-bugs'), context())).toEqual([])
  })

  it('survives serialize and parse unchanged', () => {
    const definition = definitionOf(MOCK_YAML, 'hot-bugs')
    expect(parseWorkflowYaml('hot-bugs', serializeWorkflow(definition)).definition).toEqual(
      definition
    )
  })

  it('keeps every comment when the patch changes one value', () => {
    const definition = definitionOf(MOCK_YAML, 'hot-bugs')
    const patched = applyWorkflowPatchToYaml(MOCK_YAML, { ...definition, maxActive: 3 })
    for (const comment of MOCK_COMMENTS) {
      expect(patched).toContain(comment)
    }
    expect(patched).toContain('max_active: 3')
    expect(parseWorkflowYaml('hot-bugs', patched).definition).toEqual({
      ...definition,
      maxActive: 3
    })
  })

  it('keeps every comment when the patch changes nothing', () => {
    const definition = definitionOf(MOCK_YAML, 'hot-bugs')
    const patched = applyWorkflowPatchToYaml(MOCK_YAML, definition)
    for (const comment of MOCK_COMMENTS) {
      expect(patched).toContain(comment)
    }
    expect(parseWorkflowYaml('hot-bugs', patched).definition).toEqual(definition)
  })

  it('removes steps and rewrites outputs that the new definition drops', () => {
    const definition = definitionOf(MOCK_YAML, 'hot-bugs')
    const steps = Object.fromEntries(
      Object.entries(definition.steps).filter(([stepId]) => stepId !== 'tell-me-timeout')
    )
    const next: WorkflowDefinition = {
      ...definition,
      steps: {
        ...steps,
        'wait-merge': {
          type: 'wait',
          for: 'pr_merged',
          timeout: '14d',
          met: 'file-follow-up',
          notMet: 'end'
        }
      }
    }
    const patched = applyWorkflowPatchToYaml(MOCK_YAML, next)
    expect(patched).not.toContain('tell-me-timeout')
    expect(parseWorkflowYaml('hot-bugs', patched).definition).toEqual(next)
    expect(patched).toContain('# default for start-work steps')
  })

  it('falls back to a fresh file when the existing text is not a mapping', () => {
    const definition = definitionOf(MOCK_YAML, 'hot-bugs')
    const patched = applyWorkflowPatchToYaml('- not\n- a mapping\n', definition)
    expect(parseWorkflowYaml('hot-bugs', patched).definition).toEqual(definition)
  })
})

describe('structural problems', () => {
  it('rejects an id that is not a slug', () => {
    const result = parseWorkflowYaml('Hot Bugs', MOCK_YAML)
    expect(result.definition).toBeNull()
    expect(result.problems.map((problem) => problem.code)).toEqual(['invalid_id'])
  })

  it('reports a syntax error with its position', () => {
    const result = parseWorkflowYaml('demo', 'name: [unclosed\nstart: a\n')
    expect(result.definition).toBeNull()
    expect(result.problems[0]).toMatchObject({ code: 'yaml_syntax' })
    expect(result.problems[0].line).toBeGreaterThan(0)
  })

  it('reports an unresolved alias as a positioned syntax problem', () => {
    const result = parseWorkflowYaml('demo', 'id: demo\nname: *missing\n')
    expect(result.definition).toBeNull()
    expect(result.problems).toEqual([
      expect.objectContaining({ code: 'yaml_syntax', line: 2, column: 7 })
    ])
  })

  it('reports a document that is not a mapping at line 1', () => {
    const result = parseWorkflowYaml('demo', '- a\n- b\n')
    expect(result.definition).toBeNull()
    expect(result.problems).toEqual([
      expect.objectContaining({ code: 'yaml_not_mapping', line: 1, column: 1 })
    ])
  })

  it('points a bad value at its key', () => {
    const raw = workflowYaml(COMMENT_STEP).replace('max_active: 1', 'max_active: 99')
    const result = parseWorkflowYaml('demo', raw)
    expect(result.definition).toBeNull()
    expect(result.problems).toEqual([
      expect.objectContaining({
        code: 'schema',
        field: 'max_active',
        line: lineOf(raw, 'max_active'),
        column: 1
      })
    ])
  })

  it('names an unknown field and the step it sits in', () => {
    const raw = workflowYaml(
      `  a:\n    issue_action: { comment: hi }\n    next: end\n    bogus: 1\n`
    )
    const result = parseWorkflowYaml('demo', raw)
    expect(result.problems).toEqual([
      expect.objectContaining({
        code: 'schema',
        stepId: 'a',
        field: 'bogus',
        line: lineOf(raw, 'bogus')
      })
    ])
  })

  it('requires exactly one kind key per step', () => {
    const none = parseWorkflowYaml('demo', workflowYaml('  a:\n    next: end\n'))
    expect(none.problems[0]).toMatchObject({ code: 'schema', stepId: 'a' })
    const two = parseWorkflowYaml(
      'demo',
      workflowYaml(
        '  a:\n    notify: { to: [desktop] }\n    issue_action: { comment: hi }\n    next: end\n'
      )
    )
    expect(two.problems[0]).toMatchObject({ code: 'schema', stepId: 'a' })
  })

  it('reserves end and rejects ids that are not slugs', () => {
    const reserved = parseWorkflowYaml(
      'demo',
      workflowYaml(`${COMMENT_STEP}  end:\n    notify: { to: [desktop] }\n    next: end\n`)
    )
    expect(reserved.problems).toEqual([expect.objectContaining({ code: 'schema', stepId: 'end' })])
    const shouting = parseWorkflowYaml(
      'demo',
      workflowYaml(`${COMMENT_STEP}  Bad Id:\n    notify: { to: [desktop] }\n    next: end\n`)
    )
    expect(shouting.problems[0]).toMatchObject({ code: 'schema', stepId: 'Bad Id' })
  })

  it('rejects a yaml id that differs from the file name', () => {
    const raw = workflowYaml(COMMENT_STEP).replace('id: demo', 'id: other')
    const result = parseWorkflowYaml('demo', raw)
    expect(result.problems).toEqual([
      expect.objectContaining({ code: 'schema', field: 'id', line: 1 })
    ])
  })

  it('suggests the nearest action for a near miss and returns no definition', () => {
    const raw = workflowYaml('  a:\n    action: worktree-run\n    done: end\n')
    const result = parseWorkflowYaml('demo', raw)
    expect(result.definition).toBeNull()
    expect(result.problems).toEqual([
      expect.objectContaining({
        code: 'unknown_action',
        stepId: 'a',
        field: 'action',
        line: lineOf(raw, 'worktree-run'),
        message: expect.stringContaining('did you mean "worktree_run"?')
      })
    ])
  })

  it('offers no suggestion when no action is close', () => {
    const result = parseWorkflowYaml(
      'demo',
      workflowYaml('  a:\n    action: deploy\n    done: end\n')
    )
    expect(result.problems[0]).toMatchObject({
      code: 'unknown_action',
      message: 'Unknown action "deploy"'
    })
  })

  it('needs days for a days wait and a timeout that outlasts it', () => {
    const missing = parseWorkflowYaml(
      'demo',
      workflowYaml('  a:\n    wait: { for: days }\n    met: end\n')
    )
    expect(missing.problems[0]).toMatchObject({ code: 'schema', stepId: 'a', field: 'wait' })
    const tooShort = parseWorkflowYaml(
      'demo',
      workflowYaml('  a:\n    wait: { for: days, days: 10, timeout: 7d }\n    met: end\n')
    )
    expect(tooShort.problems[0]).toMatchObject({
      code: 'schema',
      stepId: 'a',
      field: 'wait.timeout'
    })
    const fine = parseWorkflowYaml(
      'demo',
      workflowYaml('  a:\n    wait: { for: days, days: 10, timeout: 11d }\n    met: end\n')
    )
    expect(fine.problems).toEqual([])
  })

  it('fills the default timeout for a wait that names none', () => {
    const definition = definitionOf(
      workflowYaml('  a:\n    wait: { for: approval }\n    met: end\n')
    )
    expect(definition.steps.a).toMatchObject({ type: 'wait', timeout: '7d' })
  })

  it('refuses a relate without a file in the same step', () => {
    const result = parseWorkflowYaml(
      'demo',
      workflowYaml(
        '  a:\n    issue_action: { relate: { relation: related, to: filed } }\n    next: end\n'
      )
    )
    expect(result.problems[0]).toMatchObject({ code: 'schema', stepId: 'a' })
  })
})

describe('graph and reference problems', () => {
  it('flags a step that points at a step that does not exist, at the line of the reference', () => {
    const raw = workflowYaml('  a:\n    issue_action: { comment: hi }\n    next: missing\n')
    expect(validationProblems(raw)).toEqual([
      expect.objectContaining({
        code: 'unknown_step',
        stepId: 'a',
        field: 'next',
        line: lineOf(raw, 'next: missing')
      })
    ])
  })

  it('flags a start that does not exist and does not also call every step unreachable', () => {
    const raw = workflowYaml(COMMENT_STEP, { start: 'nowhere' })
    expect(validationProblems(raw)).toEqual([
      expect.objectContaining({ code: 'unknown_step', field: 'start', line: lineOf(raw, 'start:') })
    ])
  })

  it('flags every step that can reach itself', () => {
    const raw = workflowYaml(
      '  a:\n    issue_action: { comment: hi }\n    next: b\n  b:\n    condition: { kind: [bug] }\n    yes: a\n    no: end\n'
    )
    const cycles = validationProblems(raw).filter((problem) => problem.code === 'cycle')
    expect(cycles.map((problem) => problem.stepId).sort()).toEqual(['a', 'b'])
    expect(cycles[0].line).toBeGreaterThan(0)
  })

  it('flags each output that can never reach the end', () => {
    const raw = workflowYaml(
      '  a:\n    issue_action: { comment: hi }\n    next: b\n  b:\n    issue_action: { comment: hi }\n    next: a\n'
    )
    const problems = validationProblems(raw).filter((problem) => problem.code === 'no_path_to_end')
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stepId: 'a', field: 'next' }),
        expect.objectContaining({ stepId: 'b', field: 'next' }),
        expect.objectContaining({ field: 'start' })
      ])
    )
  })

  it('does not treat an omitted failed or not_met output as a problem', () => {
    const raw = workflowYaml(
      '  a:\n    action: worktree_run\n    done: b\n  b:\n    wait: { for: pr_merged }\n    met: end\n'
    )
    expect(validationProblems(raw)).toEqual([])
  })

  it('flags a step nothing reaches', () => {
    const raw = workflowYaml(
      `${COMMENT_STEP}  island:\n    notify: { to: [desktop] }\n    next: end\n`
    )
    expect(validationProblems(raw)).toEqual([
      expect.objectContaining({ code: 'unreachable_step', stepId: 'island' })
    ])
  })

  it('blocks start-work steps in an also-runs workflow', () => {
    const raw = workflowYaml('  a:\n    action: worktree_run\n    done: end\n', {
      claimsIssue: false
    })
    expect(validationProblems(raw)).toEqual([
      expect.objectContaining({
        code: 'also_runs_starts_work',
        stepId: 'a',
        message: expect.stringContaining("Also runs workflows can't start work")
      })
    ])
  })

  it('flags a placeholder that is not one of the allowed tokens', () => {
    const raw = workflowYaml(
      '  a:\n    issue_action: { comment: "Fixed {{issue.title}} by {{secret}}", file: { kind: task, title: "{{issue.nope}}" } }\n    next: end\n'
    )
    const problems = validationProblems(raw).filter(
      (problem) => problem.code === 'unknown_template_token'
    )
    expect(problems.map((problem) => problem.field).sort()).toEqual([
      'issue_action.comment',
      'issue_action.file.title'
    ])
  })
})

describe('what a step names must exist on the host', () => {
  const run = (extra: string) =>
    workflowYaml(`  a:\n    action: worktree_run\n${extra}    done: end\n`)

  it('reports a pipeline that is not in the library or is invalid', () => {
    expect(validationProblems(run('    pipeline: nope\n'))).toEqual([
      expect.objectContaining({ code: 'pipeline_not_found', stepId: 'a', field: 'pipeline' })
    ])
    const broken = context({
      pipelines: [pipelineEntry('broken', undefined, { valid: false, definition: null })]
    })
    expect(validationProblems(run('    pipeline: broken\n'), broken)).toEqual([
      expect.objectContaining({ code: 'pipeline_invalid' })
    ])
  })

  it('rejects a pipeline on a new workstream, which cannot run one', () => {
    const raw = workflowYaml(
      '  a:\n    action: new_workstream\n    pipeline: bug-fix\n    done: end\n'
    )
    expect(validationProblems(raw)).toEqual([
      expect.objectContaining({ code: 'pipeline_invalid', stepId: 'a', field: 'pipeline' })
    ])
  })

  it('needs a repo when the project has none or several, and checks the one named', () => {
    const none = context({ repoIds: [] })
    const several = context({ repoIds: ['quirky', 'mobile'] })
    expect(validationProblems(run(''), none)[0]).toMatchObject({
      code: 'repo_required',
      stepId: 'a'
    })
    expect(validationProblems(run(''), several)[0]).toMatchObject({ code: 'repo_required' })
    expect(validationProblems(run('    repo: mobile\n'), several)).toEqual([])
    expect(validationProblems(run('    repo: elsewhere\n'), several)).toEqual([
      expect.objectContaining({ code: 'repo_not_found', field: 'repo' })
    ])
  })

  it('accepts an omitted repo when the project has exactly one', () => {
    expect(validationProblems(run(''))).toEqual([])
  })

  it('reports a workstream or bot that is not there, and bots on a host without them', () => {
    const feed = workflowYaml(
      '  a:\n    action: feed_workstream\n    workstream: gone\n    done: end\n'
    )
    expect(validationProblems(feed)).toEqual([
      expect.objectContaining({ code: 'workstream_not_found', field: 'workstream' })
    ])
    const bot = workflowYaml('  a:\n    action: hand_to_bot\n    bot: ghost\n    done: end\n')
    expect(validationProblems(bot)).toEqual([
      expect.objectContaining({ code: 'bot_not_found', field: 'bot' })
    ])
    expect(validationProblems(bot, context({ botsAvailable: false }))).toEqual([
      expect.objectContaining({ code: 'bots_unavailable' })
    ])
  })
})

describe('a folder project', () => {
  const folder = context({ isFolderProject: true, repoIds: [] })
  const worktreeRun = (extra: string) =>
    workflowYaml(`  a:\n    action: worktree_run\n${extra}    done: end\n`)

  it('accepts a worktree run that names no repo or base', () => {
    expect(validationProblems(worktreeRun(''), folder)).toEqual([])
    expect(validationProblems(worktreeRun('    pipeline: bug-fix\n'), folder)).toEqual([])
  })

  it('rejects a worktree run that names a repo or a base', () => {
    for (const field of ['repo', 'base']) {
      expect(validationProblems(worktreeRun(`    ${field}: main\n`), folder)).toEqual([
        expect.objectContaining({
          code: 'schema',
          stepId: 'a',
          field,
          message: 'A folder project has no repo or base'
        })
      ])
    }
  })

  it('rejects a pipeline that needs git', () => {
    const needsGit = context({
      isFolderProject: true,
      repoIds: [],
      pipelines: [
        pipelineEntry('with-pr', {
          kind: 'evidence',
          check: 'draft-pr-open',
          command: 'gh pr view',
          timeoutSeconds: 60,
          attempts: 1
        })
      ]
    })
    expect(validationProblems(worktreeRun('    pipeline: with-pr\n'), needsGit)).toEqual([
      expect.objectContaining({
        code: 'pipeline_needs_git',
        message: 'This pipeline needs git (draft PR gate), and this project is a folder'
      })
    ])
  })

  it('still needs an explicit repo for a new workstream', () => {
    const raw = workflowYaml('  a:\n    action: new_workstream\n    done: end\n')
    expect(validationProblems(raw, folder)).toEqual([
      expect.objectContaining({ code: 'repo_required', stepId: 'a' })
    ])
  })
})

describe('starter templates', () => {
  it('parse and validate cleanly once the host has what they name', () => {
    const host = context({ workstreams: [{ id: 'choose-a-workstream' }] })
    for (const starter of WORKFLOW_STARTERS) {
      const result = parseWorkflowYaml(starter.id, starter.yaml)
      expect(result.problems).toEqual([])
      expect(result.definition).toEqual(starter.definition)
      expect(validateWorkflow(starter.definition, host)).toEqual([])
    }
  })
})
