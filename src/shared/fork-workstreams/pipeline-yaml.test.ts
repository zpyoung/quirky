import { describe, expect, it } from 'vitest'
import {
  BLANK_STARTER_YAML,
  BUG_FIX_STARTER_YAML,
  FEATURE_STARTER_YAML,
  starterYamlFor
} from './pipeline-starters'
import {
  applyPipelinePatchToYaml,
  isValidPipelineId,
  parsePipelineYaml,
  validatePipelineDefinition,
  validatePipelineLibrary
} from './pipeline-yaml'
import type {
  LensSpec,
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineStage,
  ReviewStageConfig,
  TaskGraphStageConfig
} from './workstream-pipeline-types'

function entryFromYaml(id: string, rawYaml: string): PipelineLibraryEntry {
  const parsed = parsePipelineYaml(id, rawYaml)
  return {
    id,
    filePath: `/tmp/pipelines/${id}.yaml`,
    rawYaml,
    valid: parsed.definition !== null && parsed.issues.length === 0,
    definition: parsed.definition,
    issues: parsed.issues,
    updatedAt: '2026-12-07T00:00:00.000Z'
  }
}

describe('isValidPipelineId', () => {
  it('accepts lowercase alphanumeric ids with hyphens and underscores up to 64 chars', () => {
    expect(isValidPipelineId('a')).toBe(true)
    expect(isValidPipelineId('bug-fix')).toBe(true)
    expect(isValidPipelineId('feature_v2')).toBe(true)
    expect(isValidPipelineId('a'.repeat(64))).toBe(true)
  })

  it('rejects uppercase, leading punctuation, traversal, or overlong ids', () => {
    expect(isValidPipelineId('')).toBe(false)
    expect(isValidPipelineId('-bug')).toBe(false)
    expect(isValidPipelineId('_bug')).toBe(false)
    expect(isValidPipelineId('BugFix')).toBe(false)
    expect(isValidPipelineId('../escape')).toBe(false)
    expect(isValidPipelineId('a'.repeat(65))).toBe(false)
  })
})

describe('pipeline starters', () => {
  it('parses feature, bug-fix, and blank starters with zero validation issues', () => {
    const feature = entryFromYaml('feature', FEATURE_STARTER_YAML)
    const bugFix = entryFromYaml('bug-fix', BUG_FIX_STARTER_YAML)
    const blank = entryFromYaml('custom', BLANK_STARTER_YAML)

    expect(feature.issues).toEqual([])
    expect(feature.valid).toBe(true)
    expect(feature.definition?.defaultFor).toEqual(['task'])
    expect(feature.definition?.stages.map((s) => s.id)).toEqual([
      'brainstorm',
      'tech-spec',
      'implement',
      'simplify',
      'review',
      'draft-pr'
    ])

    expect(bugFix.issues).toEqual([])
    expect(bugFix.valid).toBe(true)
    expect(bugFix.definition?.defaultFor).toEqual(['bug'])
    expect(bugFix.definition?.stages.map((s) => s.id)).toEqual([
      'reproduce',
      'fix',
      'simplify',
      'review',
      'draft-pr'
    ])

    expect(blank.issues).toEqual([])
    expect(blank.valid).toBe(true)

    const validated = validatePipelineLibrary([feature, bugFix])
    expect(validated.every((entry) => entry.valid && entry.issues.length === 0)).toBe(true)
  })

  it('gives the Feature starter a task-graph Implement stage and a review Review stage', () => {
    const stages = entryFromYaml('feature', FEATURE_STARTER_YAML).definition?.stages ?? []
    const implement = stages.find((stage) => stage.id === 'implement')
    const review = stages.find((stage) => stage.id === 'review')

    expect(implement?.kind).toBe('task-graph')
    expect(implement?.rounds).toBeNull()
    expect(implement?.gate.kind).toBe('orchestrator')
    expect(implement?.taskGraph).toMatchObject({
      width: 4,
      requireGraphApproval: false,
      checkpoints: { enabled: true }
    })
    expect(implement?.taskGraph?.checkpoints.lenses).toHaveLength(3)
    expect(review?.kind).toBe('review')
    expect(review?.review).toMatchObject({
      threshold: 'LOW',
      roundCap: 5,
      closureRounds: true,
      fixers: { width: 4 }
    })
    expect(review?.review?.lenses).toHaveLength(3)
  })

  it('gives the Bug-fix starter a review Review stage and leaves its other stages standard', () => {
    const stages = entryFromYaml('bug-fix', BUG_FIX_STARTER_YAML).definition?.stages ?? []

    expect(stages.find((stage) => stage.id === 'review')?.kind).toBe('review')
    expect(stages.filter((stage) => stage.id !== 'review').every((stage) => !stage.kind)).toBe(true)
  })

  it('produces non-conflicting library entries via starterYamlFor', () => {
    const featureEntry = entryFromYaml('feature', FEATURE_STARTER_YAML)
    const customFromFeature = entryFromYaml(
      'custom-feature',
      starterYamlFor('feature', 'custom-feature', 'Custom Feature')
    )
    expect(customFromFeature.valid).toBe(true)
    expect(customFromFeature.definition?.id).toBe('custom-feature')
    expect(customFromFeature.definition?.name).toBe('Custom Feature')
    expect(customFromFeature.definition?.defaultFor).toEqual([])

    const validated = validatePipelineLibrary([featureEntry, customFromFeature])
    expect(validated.every((entry) => entry.valid)).toBe(true)
  })
})

describe('parsePipelineYaml and validatePipelineDefinition', () => {
  it('pins SC-15 attempts 0 error to stageId, gate tab, and attempts field', () => {
    const invalidYaml = BUG_FIX_STARTER_YAML.replace('attempts: 3', 'attempts: 0')
    const result = parsePipelineYaml('bug-fix', invalidYaml)

    expect(result.definition).toBeNull()
    expect(result.issues.length).toBeGreaterThan(0)
    expect(result.issues[0]).toMatchObject({
      stageId: 'reproduce',
      tab: 'gate',
      field: 'attempts'
    })
  })

  it('rejects attempts > 10 on non-rounds evidence gate and rounds.max > 10', () => {
    const base = parsePipelineYaml('bug-fix', BUG_FIX_STARTER_YAML).definition!
    const mutated: PipelineDefinition = {
      ...base,
      stages: base.stages.map((stage) => {
        if (stage.id === 'reproduce' && stage.gate.kind === 'evidence') {
          return { ...stage, gate: { ...stage.gate, attempts: 11 } }
        }
        if (stage.id === 'simplify' && stage.rounds) {
          return { ...stage, rounds: { ...stage.rounds, max: 11 } }
        }
        return stage
      })
    }

    const issues = validatePipelineDefinition(mutated)
    expect(issues).toContainEqual(
      expect.objectContaining({ stageId: 'reproduce', tab: 'gate', field: 'attempts' })
    )
    expect(issues).toContainEqual(
      expect.objectContaining({ stageId: 'simplify', tab: 'rounds', field: 'max' })
    )
  })

  it('rejects invalid failedTestPattern regex on gate tab', () => {
    const badYaml = BUG_FIX_STARTER_YAML.replace(
      'attempts: 3',
      'attempts: 3\n      failedTestPattern: "[unclosed"'
    )
    const result = parsePipelineYaml('bug-fix', badYaml)
    expect(result.definition).toBeNull()
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        stageId: 'reproduce',
        tab: 'gate',
        field: 'failedTestPattern',
        code: 'invalid_failed_test_pattern'
      })
    )
  })

  it('rejects duplicate stage ids, empty names, missing instructions, invalid limits, and bad input refs', () => {
    const base = parsePipelineYaml('feature', FEATURE_STARTER_YAML).definition!
    const broken: PipelineDefinition = {
      ...base,
      stages: [
        {
          ...base.stages[0],
          name: '   ',
          skill: null,
          prompt: null,
          inputs: [{ stageId: 'implement', output: 'missing' }],
          limits: {
            softMinutes: 60,
            hardMinutes: 30,
            idleMinutes: 0,
            noProgressMinutes: 20,
            relaunches: 11
          }
        },
        {
          ...base.stages[1],
          id: base.stages[0].id
        }
      ]
    }

    const issues = validatePipelineDefinition(broken)
    expect(issues).toContainEqual(
      expect.objectContaining({ stageId: 'brainstorm', tab: 'instructions', field: 'name' })
    )
    expect(issues).toContainEqual(
      expect.objectContaining({ stageId: 'brainstorm', tab: 'instructions', field: 'skill' })
    )
    expect(issues).toContainEqual(
      expect.objectContaining({ stageId: 'brainstorm', tab: 'io', field: 'inputs' })
    )
    expect(issues).toContainEqual(
      expect.objectContaining({ stageId: 'brainstorm', tab: 'limits', field: 'softMinutes' })
    )
    expect(issues).toContainEqual(
      expect.objectContaining({ stageId: 'brainstorm', tab: 'limits', field: 'idleMinutes' })
    )
    expect(issues).toContainEqual(
      expect.objectContaining({ stageId: 'brainstorm', tab: 'limits', field: 'relaunches' })
    )
    expect(issues).toContainEqual(
      expect.objectContaining({
        stageId: 'brainstorm',
        tab: 'instructions',
        code: 'duplicate_stage_id'
      })
    )
  })
})

function lens(id: string, idPrefix: string): LensSpec {
  return { id, name: id, skill: null, prompt: null, cast: null, idPrefix }
}

const COMMAND_SPEC = { command: 'pnpm test', ci: null, timeoutSeconds: 600 }

function taskGraphConfig(overrides: Partial<TaskGraphStageConfig> = {}): TaskGraphStageConfig {
  return {
    width: 3,
    requireGraphApproval: false,
    implementerCast: null,
    gate: {
      build: null,
      targetedTest: null,
      testGlob: null,
      fullSuite: COMMAND_SPEC,
      mergeGateCi: null,
      timeoutSeconds: 600
    },
    checkpoints: { enabled: true, maxOpen: 2, lenses: [lens('correctness', 'C')] },
    ...overrides
  }
}

function reviewConfig(overrides: Partial<ReviewStageConfig> = {}): ReviewStageConfig {
  return {
    lenses: [lens('correctness', 'C'), lens('safety', 'S')],
    threshold: 'HIGH',
    roundCap: 3,
    closureRounds: true,
    entryGate: COMMAND_SPEC,
    fixers: { cast: null, width: 2 },
    ...overrides
  }
}

function withKindStage(stage: Partial<PipelineStage>): PipelineDefinition {
  const base = parsePipelineYaml('feature', FEATURE_STARTER_YAML).definition!
  const template = base.stages[0]
  return {
    ...base,
    stages: [
      {
        ...template,
        id: 'engine',
        skill: null,
        prompt: null,
        rounds: null,
        gate: { kind: 'orchestrator' },
        ...stage
      }
    ]
  }
}

describe('validatePipelineDefinition stage kinds', () => {
  it('accepts a well-formed task-graph stage without instructions', () => {
    const def = withKindStage({ kind: 'task-graph', taskGraph: taskGraphConfig() })
    expect(validatePipelineDefinition(def)).toEqual([])
  })

  it('requires the kind config', () => {
    expect(validatePipelineDefinition(withKindStage({ kind: 'task-graph' }))).toContainEqual(
      expect.objectContaining({ tab: 'tasks', code: 'missing_task_graph_config' })
    )
    const review = validatePipelineDefinition(withKindStage({ kind: 'review', review: null }))
    expect(review.map((issue) => issue.code)).toContain('missing_review_config')
  })

  it('rejects rounds and non-orchestrator gates on both kinds', () => {
    for (const kind of ['task-graph', 'review'] as const) {
      const issues = validatePipelineDefinition(
        withKindStage({
          kind,
          taskGraph: taskGraphConfig(),
          review: reviewConfig(),
          rounds: {
            mode: 'single-agent',
            max: 2,
            stopOnNoProgress: false,
            agent: { cast: null, skill: 'x', prompt: null }
          },
          gate: { kind: 'approval' }
        })
      )
      expect(issues.map((issue) => issue.code)).toEqual(
        expect.arrayContaining(['rounds_not_allowed', 'gate_kind_not_orchestrator'])
      )
    }
  })

  it('rejects the SDD skill in a task-graph stage', () => {
    const issues = validatePipelineDefinition(
      withKindStage({
        kind: 'task-graph',
        taskGraph: taskGraphConfig(),
        skill: 'quirk:subagent-driven-development'
      })
    )
    expect(issues).toContainEqual(
      expect.objectContaining({ code: 'sdd_skill_in_task_graph', tab: 'instructions' })
    )
  })

  it('routes task-graph range and gate issues to tasks and checkpoints', () => {
    const issues = validatePipelineDefinition(
      withKindStage({
        kind: 'task-graph',
        taskGraph: taskGraphConfig({
          width: 9,
          gate: {
            build: null,
            targetedTest: null,
            testGlob: null,
            fullSuite: {
              command: 'x',
              ci: { provider: 'github', workflow: 'w', inputs: {} },
              timeoutSeconds: 1
            },
            mergeGateCi: null,
            timeoutSeconds: 1
          },
          checkpoints: { enabled: true, maxOpen: 5, lenses: [] }
        })
      })
    )
    expect(issues).toContainEqual(expect.objectContaining({ tab: 'tasks', code: 'invalid_width' }))
    expect(issues).toContainEqual(
      expect.objectContaining({ tab: 'tasks', code: 'invalid_gate_command' })
    )
    expect(issues).toContainEqual(
      expect.objectContaining({ tab: 'checkpoints', code: 'invalid_checkpoint_cap' })
    )
    expect(issues).toContainEqual(
      expect.objectContaining({ tab: 'checkpoints', code: 'missing_lenses' })
    )
  })

  it('routes review issues to lenses and exit', () => {
    const issues = validatePipelineDefinition(
      withKindStage({
        kind: 'review',
        review: reviewConfig({
          lenses: [lens('a', 'ab1'), lens('a', 'C'), lens('b', 'C')],
          roundCap: 11,
          fixers: { cast: null, width: 0 },
          entryGate: { command: null, ci: null, timeoutSeconds: 1 }
        })
      })
    )
    expect(issues.filter((issue) => issue.code === 'invalid_lens')).toHaveLength(3)
    expect(issues).toContainEqual(
      expect.objectContaining({ tab: 'exit', code: 'invalid_round_cap' })
    )
    expect(issues).toContainEqual(expect.objectContaining({ tab: 'exit', code: 'invalid_width' }))
    expect(issues).toContainEqual(
      expect.objectContaining({ tab: 'exit', code: 'invalid_gate_command' })
    )
  })

  it('routes zod paths under taskGraph and review to the matching tabs', () => {
    const rawTaskGraph = parsePipelineYaml(
      'feature',
      FEATURE_STARTER_YAML.replace(
        'id: brainstorm',
        'id: brainstorm\n    kind: task-graph\n    taskGraph: { width: "wide" }'
      )
    )
    expect(rawTaskGraph.issues).toContainEqual(
      expect.objectContaining({ stageId: 'brainstorm', tab: 'tasks', field: 'width' })
    )
    const rawReview = parsePipelineYaml(
      'feature',
      FEATURE_STARTER_YAML.replace(
        'id: brainstorm',
        'id: brainstorm\n    kind: review\n    review: { roundCap: "x" }'
      )
    )
    expect(rawReview.issues).toContainEqual(
      expect.objectContaining({ stageId: 'brainstorm', tab: 'exit', field: 'roundCap' })
    )
  })
})

describe('validatePipelineLibrary', () => {
  it('marks duplicate defaultFor issue kinds on both conflicting entries', () => {
    const first = entryFromYaml('feature', FEATURE_STARTER_YAML)
    const second = entryFromYaml(
      'feature-two',
      FEATURE_STARTER_YAML.replace('id: feature', 'id: feature-two')
    )

    const validated = validatePipelineLibrary([first, second])
    expect(validated[0].valid).toBe(false)
    expect(validated[1].valid).toBe(false)
    expect(validated[0].issues).toContainEqual(
      expect.objectContaining({
        tab: 'meta',
        field: 'defaultFor',
        code: 'duplicate_default_kind'
      })
    )
    expect(validated[1].issues).toContainEqual(
      expect.objectContaining({
        tab: 'meta',
        field: 'defaultFor',
        code: 'duplicate_default_kind'
      })
    )
  })
})

describe('applyPipelinePatchToYaml', () => {
  it('preserves comments and key order while updating changed stage values by stage id', () => {
    const raw = [
      '# Top pipeline comment',
      'name: Bug fix # inline name comment',
      'id: bug-fix',
      'description: Fix bugs cleanly',
      'defaultFor:',
      '  - bug',
      'stages:',
      '  # Reproduce stage comment',
      '  - name: Reproduce',
      '    id: reproduce',
      '    prompt: Write a failing test.',
      '    skill: null',
      '    gate:',
      '      kind: evidence',
      '      check: test-fails-now',
      '      attempts: 3 # attempts comment',
      '      timeoutSeconds: 600',
      '    rounds: null',
      '    required: true',
      '  # Review stage comment',
      '  - id: review',
      '    name: Review',
      '    prompt: null',
      '    skill: null',
      '    gate:',
      '      kind: reviewer',
      '    rounds:',
      '      mode: check-then-fix',
      '      max: 3 # round cap comment',
      '      stopOnNoProgress: true',
      '      check:',
      '        cast:',
      '          primary:',
      '            kind: rule',
      '            rule: different-family',
      '          fallbacks: []',
      '        skill: null',
      '        prompt: Review changes.',
      '      fix:',
      '        cast: null',
      '        skill: null',
      '        prompt: Fix findings.',
      '    required: true',
      ''
    ].join('\n')

    const parsed = parsePipelineYaml('bug-fix', raw)
    expect(parsed.definition).not.toBeNull()

    const nextDef: PipelineDefinition = {
      ...parsed.definition!,
      stages: parsed.definition!.stages.map((stage) =>
        stage.id === 'review' && stage.rounds
          ? { ...stage, rounds: { ...stage.rounds, max: 2 } }
          : stage
      )
    }

    const patched = applyPipelinePatchToYaml(raw, nextDef)

    expect(patched).toContain('# Top pipeline comment')
    expect(patched).toContain('# inline name comment')
    expect(patched).toContain('# Reproduce stage comment')
    expect(patched).toContain('# attempts comment')
    expect(patched).toContain('# Review stage comment')
    expect(patched).toContain('# round cap comment')
    expect(patched.indexOf('name: Bug fix')).toBeLessThan(patched.indexOf('id: bug-fix'))
    expect(patched.indexOf('name: Reproduce')).toBeLessThan(patched.indexOf('id: reproduce'))

    const reparsed = parsePipelineYaml('bug-fix', patched)
    expect(reparsed.issues).toEqual([])
    expect(reparsed.definition?.stages.find((s) => s.id === 'review')?.rounds?.max).toBe(2)
  })
})
