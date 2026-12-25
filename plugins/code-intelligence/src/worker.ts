import { definePlugin } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { provideBehavior } from './behavior-provider'
import { provideConsumers } from './consumers-provider'
import { explorerCommands } from './explorer/explorer-commands'
import { listProjects } from './explorer/explorer-indexes'
import { openContext } from './explorer/review-context'
import { provideFailure } from './failure-provider'
import { provideFlow, purgeUngranted, type OpenIndex } from './flow-provider'
import { runTool } from './index-tools'
import { provideMatch } from './match-provider'
import { provideObservations } from './observation-provider'
import { openObservations } from './observation/observations'
import { providePinnedIndex, provideSavedIndexes } from './pinned-index-provider'
import { approvalOf } from './project-approval'
import type { IndexContext } from './refresh/index-context'
import { RefreshSessions } from './refresh/refresh-sessions'
import { openIndexDb } from './store/index-db'
import { IndexStore } from './store/index-store'
import { provideSummary } from './summary-provider'

const SWEEP_MS = 60 * 60 * 1000

const claimSchema = z.object({ lease: z.object({ jobId: z.string(), token: z.string() }) })

let activeIndex: Promise<OpenIndex> | null = null
let generation = 0
/** Ends the questions that are being answered when the plugin stops or reloads. */
let running = new AbortController()

export default definePlugin({
  prepare(registry) {
    const activation = ++generation
    running.abort()
    const { signal } = (running = new AbortController())
    const open = async (context: IndexContext): Promise<OpenIndex> => {
      const { path } = await context.profile.directory()
      if (activation !== generation) {
        throw new Error('stale_generation')
      }
      activeIndex ??= Promise.resolve().then(() => {
        const store = new IndexStore(openIndexDb(path))
        try {
          const observations = openObservations(path)
          return { store, sessions: new RefreshSessions(store), observations }
        } catch (error) {
          store.close()
          throw error
        }
      })
      const opening = activeIndex
      const opened = await opening.catch((error: unknown) => {
        // The next command tries again instead of repeating this failure.
        activeIndex = activeIndex === opening ? null : activeIndex
        throw error
      })
      return { ...opened, budget: { signal } }
    }
    registry.command('index.tools', (context, input) =>
      runTool(context, input, () => open(context))
    )
    registry.command('flow.trace', (context, input) =>
      provideFlow('trace_flow', context, input, () => open(context))
    )
    registry.command('flow.impact', (context, input) =>
      provideFlow('change_impact', context, input, () => open(context))
    )
    registry.command('behavior.compare', (context, input) =>
      provideBehavior(context, input, () => open(context))
    )
    registry.command('failure.analyze', (context, input) =>
      provideFailure(context, input, () => open(context))
    )
    registry.command('observation.status', (context, input) =>
      provideObservations('observation_status', context, input, () => open(context))
    )
    registry.command('observation.read', (context, input) =>
      provideObservations('read_observations', context, input, () => open(context))
    )
    registry.command('observation.match', (context, input) =>
      provideMatch(context, input, () => open(context))
    )
    registry.command('summary.read', (context, input) =>
      provideSummary(context, input, () => open(context))
    )
    registry.command('consumers.read', (context, input) =>
      provideConsumers(context, input, () => open(context))
    )
    registry.command('index.pinned', (context, input) =>
      providePinnedIndex(context, input, () => open(context))
    )
    registry.command('index.saved', (context, input) =>
      provideSavedIndexes(context, input, () => open(context))
    )
    registry.command('slot.open', () => ({ panelId: 'explorer' }))
    registry.command('explorer.projects', listProjects)
    for (const [id, run] of Object.entries(explorerCommands)) {
      registry.command(id, (context, input) => run(context, input, () => open(context)))
    }
    registry.command('context.open', (context, input) =>
      openContext(context, input, () => open(context))
    )
    registry.command('index.sweep', async (context, input) => {
      const { lease } = claimSchema.parse(input)
      const index = await open(context)
      const approval = approvalOf(await context.projects.catalog())
      purgeUngranted(index, approval)
      await index.sessions.endIdle(context)
      // An owner who can't be reached now is asked by the next sweep.
      await index.observations.tend(context, approval).catch(() => null)
      await context.jobs.checkpoint({
        lease,
        checkpoint: null,
        status: 'queued',
        dueAt: Date.now() + SWEEP_MS
      })
    })
  },
  async dispose() {
    generation += 1
    running.abort()
    const opened = await activeIndex?.catch(() => null)
    activeIndex = null
    opened?.store.close()
    opened?.observations.close()
  }
})
