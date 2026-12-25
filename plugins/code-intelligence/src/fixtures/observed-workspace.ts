import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { z } from 'zod'
import { runTool } from '../index-tools'
import { OBSERVATION_LIMITS } from '../observation/observation-contract'
import { openObservationDb } from '../observation/observation-db'
import { ObservationStore } from '../observation/observation-store'
import { Observations } from '../observation/observations'
import type { IndexContext } from '../refresh/index-context'
import { indexedWorkspace } from './indexed-workspace'
import { ownerInbox } from './owner-inbox'
import { RECORDED_RUN } from './recorded-spans'
import type { SourceHostOptions } from './source-host'

const answered = z.object({ ok: z.literal(true), value: z.record(z.string(), z.unknown()) })
const requested = z.object({ value: z.object({ approvalId: z.string() }) })

type Options = SourceHostOptions & {
  files?: Record<string, string>
  limits?: Partial<typeof OBSERVATION_LIMITS>
}

/** A workspace whose spans have a clock and limits of their own, asked through the project tools. */
export function observedWorkspace({ files = {}, limits, ...options }: Options = {}) {
  const owner = ownerInbox()
  const {
    directory,
    host,
    open: openIndex,
    refresh
  } = indexedWorkspace(files, undefined, {
    ...options,
    ownerApprovals: owner.ownerApprovals
  })
  const clock = { now: Date.UTC(2026, 11, 25) }
  const allowed = { ...OBSERVATION_LIMITS, ...limits }
  const start = () =>
    new Observations(
      new ObservationStore(openObservationDb(directory), allowed, () => clock.now),
      allowed
    )
  let observations = start()
  onTestFinished(() => observations.close())
  const open = async () => ({ ...(await openIndex()), observations })
  const run = (name: string, input: Record<string, unknown>, context: IndexContext) =>
    runTool(
      context,
      { method: 'call', projectKey: context.invocation?.projectKeys[0], name, input },
      open
    )
  const call = async (name: string, input: Record<string, unknown>) =>
    answered.parse(await run(name, input, host.context(directory))).value
  const binding = {
    workspaceId: host.workspaceId,
    ...RECORDED_RUN,
    ...(options.kind === 'folder' ? { build: { kind: 'manifest', digest: 'f'.repeat(64) } } : {})
  }
  return {
    directory,
    host,
    owner,
    clock,
    open,
    run,
    call,
    refresh,
    binding,
    /** Asks for a run and lets the owner answer. */
    async approve(input: Record<string, unknown> = {}) {
      const ask = { binding, ...input }
      const { approvalId } = requested.parse({
        value: await call('request_observations', ask)
      }).value
      owner.answer('approve')
      return approvalId
    },
    /** A caller that was granted another project of this host. */
    async stranger(): Promise<IndexContext> {
      const context = host.context(directory)
      const catalog = await context.projects.catalog()
      return {
        ...context,
        invocation: { kind: 'desktop', subject: 'test', projectKeys: ['project:p2'] },
        projects: {
          catalog: async () => ({
            ...catalog,
            approved: [...catalog.approved, 'project:p2'],
            projects: [...catalog.projects, { id: 'p2', displayName: 'Other', sourceRepoIds: [] }]
          })
        }
      }
    },
    /** What a new process of the plugin finds. */
    restart(whileStopped: () => void = () => {}) {
      observations.close()
      whileStopped()
      observations = start()
    },
    tend: () =>
      observations.tend(
        host.context(directory, 'job'),
        new Map([[host.projectKey, new Set([host.workspaceId])]])
      ),
    /** Every byte on disk, with the logs and the free pages. */
    storedBytes: () =>
      readdirSync(directory)
        .map((file) => readFileSync(join(directory, file), 'latin1'))
        .join('\n')
  }
}
