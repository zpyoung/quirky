import { definePlugin } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { approvalOf, runTool } from './index-tools'
import type { IndexContext } from './refresh/index-context'
import { RefreshSessions } from './refresh/refresh-sessions'
import { openIndexDb } from './store/index-db'
import { IndexStore } from './store/index-store'

const SWEEP_MS = 60 * 60 * 1000

const claimSchema = z.object({ lease: z.object({ jobId: z.string(), token: z.string() }) })

type OpenIndex = { store: IndexStore; sessions: RefreshSessions }

let activeIndex: Promise<OpenIndex> | null = null
let generation = 0

export default definePlugin({
  prepare(registry) {
    const activation = ++generation
    const open = async (context: IndexContext): Promise<OpenIndex> => {
      const { path } = await context.profile.directory()
      if (activation !== generation) {
        throw new Error('stale_generation')
      }
      activeIndex ??= Promise.resolve().then(() => {
        const store = new IndexStore(openIndexDb(path))
        return { store, sessions: new RefreshSessions(store) }
      })
      const opening = activeIndex
      return opening.catch((error: unknown) => {
        // The next command tries again instead of repeating this failure.
        activeIndex = activeIndex === opening ? null : activeIndex
        throw error
      })
    }
    registry.command('index.tools', (context, input) =>
      runTool(context, input, () => open(context))
    )
    registry.command('index.sweep', async (context, input) => {
      const { lease } = claimSchema.parse(input)
      const { store, sessions } = await open(context)
      store.purge(approvalOf(await context.projects.catalog()))
      await sessions.endIdle(context)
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
    const opened = await activeIndex?.catch(() => null)
    activeIndex = null
    opened?.store.close()
  }
})
