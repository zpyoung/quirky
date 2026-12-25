import { expect, it } from 'vitest'
import { pipelineDefinitionSchema } from '../domain/pipeline-schema'
import { listRecentRuns } from './captured-records'
import { PROJECT, recordedRuns, RUN, STARTED_AT } from './recorded-run-fixture'

const definition = pipelineDefinitionSchema.parse({
  id: 'feature',
  name: 'Feature',
  stages: [
    {
      id: 'build',
      name: 'Build',
      gate: { kind: 'approval' },
      outputs: [{ key: 'notes', path: 'reports/notes.md' }]
    },
    {
      id: 'review',
      name: 'Review',
      gate: { kind: 'reviewer' },
      outputs: [{ key: 'verdict', path: 'reports/verdict.md' }]
    }
  ]
})

it('lists the last runs of one project with only the outputs that exist', () => {
  const recorded = recordedRuns()
  recorded.add('run_elsewhere', 'project:p2')
  const run = recorded.runs.getRun(PROJECT, RUN)!
  const at = new Date(STARTED_AT + 60_000).toISOString()
  const build = { ...run.stages.build!, status: 'passed' as const, finishedAt: at }
  recorded.runs.commitRun({
    ...run,
    runId: 'run_latest',
    definition,
    stages: { ...run.stages, build },
    updatedAt: at
  })

  const recent = listRecentRuns(recorded.runs, PROJECT, { limit: 1 })
  expect(recent).toEqual({
    total: 2,
    runs: [
      {
        runId: 'run_latest',
        pipelineName: 'Feature',
        status: 'running',
        startedAt: run.startedAt,
        updatedAt: at,
        finishedAt: null,
        outputs: [{ id: 'run_latest/build/notes', path: 'reports/notes.md' }],
        outputCount: 1
      }
    ]
  })
  recorded.store.close()
})
