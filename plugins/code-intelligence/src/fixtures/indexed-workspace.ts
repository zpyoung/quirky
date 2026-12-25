import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { z } from 'zod'
import type { FlowBudgetOptions } from '../flow/flow-budget'
import { runTool } from '../index-tools'
import { openMappings } from '../mapping/mapping-store'
import { openObservations } from '../observation/observations'
import type { IndexContext } from '../refresh/index-context'
import { RefreshSessions } from '../refresh/refresh-sessions'
import { openIndexDb } from '../store/index-db'
import { IndexStore } from '../store/index-store'
import { sourceHost, type SourceHostOptions } from './source-host'

const readyResult = z.object({
  ok: z.literal(true),
  value: z.object({ status: z.literal('ready'), generation: z.object({ id: z.string() }) })
})

/** Files in memory with an index of their own, asked through the project tools. */
export function indexedWorkspace(
  files: Record<string, string>,
  budget?: FlowBudgetOptions,
  options?: SourceHostOptions
) {
  const directory = mkdtempSync(join(tmpdir(), 'code-intelligence-tools-'))
  const store = new IndexStore(openIndexDb(directory))
  const observations = openObservations(directory)
  const mappings = openMappings(directory)
  onTestFinished(() => {
    store.close()
    observations.close()
    mappings?.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const sessions = new RefreshSessions(store)
  const host = sourceHost(files, options)
  const open = async () => ({ store, sessions, observations, mappings, budget })
  const run = (input: unknown, context: IndexContext = host.context(directory)) =>
    runTool(context, input, open)
  const call = (name: string, input: Record<string, unknown>) =>
    run({ method: 'call', projectKey: host.projectKey, name, input })
  let refreshes = 0
  const refresh = async (view: Record<string, unknown> = {}) => {
    refreshes += 1
    const answer = await call('refresh_index', {
      operationId: `operation-${refreshes}`,
      workspaceId: host.workspaceId,
      ...view
    })
    return readyResult.parse(answer).value.generation.id
  }
  return { directory, host, open, run, call, refresh }
}
