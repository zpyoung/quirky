import { describe, expect, it } from 'vitest'
import type { LoopRubric } from './loop-rubric'
import { rubricSetupProblem, type RubricSetup } from './loop-rubric-setup'

const RUBRIC: LoopRubric = {
  rubric: {
    version: 1,
    id: 'brief',
    revision: 1,
    criteria: [
      {
        id: 'sources',
        name: 'Every claim names a source',
        role: 'mandatory',
        anchors: [
          { score: 0, observable: 'No sources' },
          { score: 1, observable: 'A source for every claim' }
        ],
        passAt: 1,
        evidence: ['text']
      }
    ],
    minimumScored: 0
  },
  artifacts: [{ id: 'brief', kind: 'text', path: 'brief.md' }],
  maxSamples: 1,
  pairwise: false
}

type Change = {
  assessor?: 'claude' | 'codex'
  rubric?: Partial<LoopRubric>
  config?: Partial<RubricSetup['config']>
  setup?: Partial<Omit<RubricSetup, 'config'>>
}

function problem({ assessor, rubric, config, setup }: Change) {
  return rubricSetupProblem({
    workspaceKind: 'git',
    agent: 'claude',
    callsAreMetered: true,
    judgeReadsScreenshots: true,
    ...setup,
    config: {
      caps: {},
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        ...(assessor === undefined ? {} : { assessor }),
        objective: {
          kind: 'complete',
          signals: [
            {
              id: 'quality',
              required: true,
              runWhen: 'every-iteration',
              probe: { kind: 'rubric', rubric: { ...RUBRIC, ...rubric } }
            }
          ]
        }
      },
      ...config
    }
  })
}

const artifacts = (kind: 'diff' | 'screenshot') =>
  kind === 'diff'
    ? [...RUBRIC.artifacts, { id: 'changes', kind }]
    : [...RUBRIC.artifacts, { id: 'shot', kind, path: 'shot.png' }]
const shots = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    id: `shot-${at}`,
    kind: 'screenshot' as const,
    path: `${at}.png`
  }))
const FOLDER = { workspaceKind: 'folder' as const }

const IMPROVE: Change['config'] = {
  adaptive: {
    version: 1,
    evidenceScope: 'loop',
    assessor: 'claude',
    objective: {
      kind: 'improve',
      metric: { command: 'bench', timeoutSeconds: 60, unit: 'ms' },
      direction: 'decrease',
      minimumChange: 1,
      comparison: { ...RUBRIC, pairwise: true }
    }
  }
}

describe('rubricSetupProblem', () => {
  it.each<[string, Change, ReturnType<typeof rubricSetupProblem>]>([
    ['a Codex loop with no judge selected', { setup: { agent: 'codex' } }, 'assessor-agent'],
    ['a Codex loop with Claude selected', { assessor: 'claude', setup: { agent: 'codex' } }, null],
    [
      'a Codex loop with Codex selected',
      { assessor: 'codex', setup: { agent: 'codex' } },
      'assessor-agent'
    ],
    [
      'a Codex loop with Claude selected and a charged cost cap',
      { assessor: 'claude', config: { caps: { maxCostUsd: 1 } }, setup: { agent: 'codex' } },
      null
    ],
    [
      'a Codex loop with Claude selected and a cost cap the host would not charge',
      {
        assessor: 'claude',
        config: { caps: { maxCostUsd: 1 } },
        setup: { agent: 'codex', callsAreMetered: false }
      },
      'cost-cap-unmetered'
    ],
    [
      'a cost cap the host would not charge',
      { config: { caps: { maxCostUsd: 1 } }, setup: { callsAreMetered: false } },
      'cost-cap-unmetered'
    ],
    [
      'a diff in a folder',
      { rubric: { artifacts: artifacts('diff') }, setup: FOLDER },
      'folder-diff'
    ],
    [
      'protected paths in a folder',
      { config: { protectedPaths: ['.env'] }, setup: FOLDER },
      'folder-protected-paths'
    ],
    ['pairwise comparison', { rubric: { pairwise: true } }, 'pairwise-needs-snapshots'],
    ['versions of an Improve goal', { config: IMPROVE }, null],
    [
      'versions in a folder, which keeps none',
      { config: IMPROVE, setup: FOLDER },
      'pairwise-needs-snapshots'
    ],
    [
      'versions compared by a Codex loop with Claude selected',
      { config: IMPROVE, setup: { agent: 'codex' } },
      null
    ],
    ['a screenshot', { rubric: { artifacts: artifacts('screenshot') }, setup: FOLDER }, null],
    [
      'a screenshot on a host whose judge reads none',
      { rubric: { artifacts: artifacts('screenshot') }, setup: { judgeReadsScreenshots: false } },
      'screenshots'
    ],
    ['four screenshots', { rubric: { artifacts: shots(4) } }, null],
    ['five screenshots', { rubric: { artifacts: shots(5) } }, 'too-many-screenshots'],
    ['a charged cost cap', { config: { caps: { maxCostUsd: 1 } } }, null],
    ['a diff in a git workspace', { rubric: { artifacts: artifacts('diff') } }, null],
    ['a text file in a folder', { setup: FOLDER }, null],
    ['no rubric at all', { config: { adaptive: undefined }, setup: { agent: 'codex' } }, null]
  ])('answers for %s', (_name, change, expected) => {
    expect(problem(change)).toBe(expected)
  })
})
