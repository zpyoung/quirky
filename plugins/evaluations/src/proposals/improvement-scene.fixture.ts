import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import { recordedStore } from '../experiments/attempt-recording'
import { improvementSection } from './improvement-section'
import { REPEATED_FAILURE } from './pattern-detectors'
import { harmfulRuns, PARENT, PARENT_ARTIFACT, snapshotOf } from './proposal-fixtures'
import { NO_WORK, type AuthorizedWork } from './proposal-work'
import type { AnalysisSnapshot } from './run-observation'

type Invocation = NonNullable<Context['invocation']>

export const PROJECT = 'project:shop'
export const AGENT = {
  agent: 'example-agent',
  session: 'a'.repeat(64),
  workspace: 'worktree:app'
}

const { definition } = PARENT.configuration

/** Runs whose issues have a recorded family, so a pattern in them can be confirmed. */
export function repeatedFailures(): AnalysisSnapshot {
  return snapshotOf(
    harmfulRuns().map((run) => ({
      ...run,
      cohort: { ...run.cohort, projectKey: PROJECT },
      signals: run.signals.map((signal) => ({ ...signal, pattern: REPEATED_FAILURE }))
    }))
  )
}

/** The section's own commands and step over stored data, a scripted Pipelines and scripted work. */
export async function openImprovements(work: AuthorizedWork = NO_WORK) {
  const fixture = await openDatasetFixture()
  fixture.admit(smallCase('alpha', 'defect'))
  fixture.admit(smallCase('alpha', 'clean-control'))
  fixture.partitions.freeze({ alpha: 'development' }, 'owner')
  const pipelines: { answer: unknown; unavailable: 'incompatible' | null } = {
    answer: { definition: { ...definition, definition: PARENT_ARTIFACT } },
    unavailable: null
  }
  const contextFor = (invocation: Partial<Invocation>): Context =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands need only these host capabilities.
    ({
      invocation: { kind: 'desktop', subject: 'owner', projectKeys: [PROJECT], ...invocation },
      secrets: fixture.secrets,
      requests: {
        send: async () =>
          pipelines.unavailable
            ? { available: false, reason: pipelines.unavailable }
            : { available: true, result: pipelines.answer }
      }
    }) as unknown as Context
  const withProjectDb = async <T>(
    _projectKey: string,
    read: (db: typeof fixture.db) => T | Promise<T>
  ): Promise<T> => read(fixture.db)
  const { commands = {}, step } = improvementSection(work)
  const run = async (
    command: string,
    input: Record<string, unknown>,
    invocation: Partial<Invocation> = {}
  ): Promise<Record<string, unknown>> =>
    z
      .record(z.string(), z.unknown())
      .parse(
        await commands[command](
          contextFor(invocation),
          { projectKey: PROJECT, ...input },
          withProjectDb
        )
      )
  return {
    ...recordedStore(fixture),
    db: fixture.db,
    pipelines,
    run,
    tool: (
      name: string,
      input: Record<string, unknown>,
      invocation: Partial<Invocation> = { kind: 'local-cli', source: AGENT }
    ) => run('proposals.tools', { method: 'call', name, input }, invocation),
    pass: async () => step?.run(contextFor({}), [PROJECT], withProjectDb, Date.now() + 10_000),
    restart: () => step?.reset()
  }
}

export type Improvements = Awaited<ReturnType<typeof openImprovements>>
