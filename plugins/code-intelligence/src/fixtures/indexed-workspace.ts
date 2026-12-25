import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { z } from 'zod'
import type { FlowBudgetOptions } from '../flow/flow-budget'
import { runTool } from '../index-tools'
import type { IndexContext } from '../refresh/index-context'
import { RefreshSessions } from '../refresh/refresh-sessions'
import { openIndexDb } from '../store/index-db'
import { IndexStore } from '../store/index-store'
import { sourceHost } from './source-host'

const readyResult = z.object({
  ok: z.literal(true),
  value: z.object({ status: z.literal('ready'), generation: z.object({ id: z.string() }) })
})

/** Files in memory with an index of their own, asked through the project tools. */
export function indexedWorkspace(files: Record<string, string>, budget?: FlowBudgetOptions) {
  const directory = mkdtempSync(join(tmpdir(), 'code-intelligence-tools-'))
  const store = new IndexStore(openIndexDb(directory))
  onTestFinished(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const sessions = new RefreshSessions(store)
  const host = sourceHost(files)
  const open = async () => ({ store, sessions, budget })
  const run = (input: unknown, context: IndexContext = host.context(directory)) =>
    runTool(context, input, open)
  const call = (name: string, input: Record<string, unknown>) =>
    run({ method: 'call', projectKey: host.projectKey, name, input })
  const refresh = async () => {
    const answer = await call('refresh_index', {
      operationId: 'operation-1',
      workspaceId: host.workspaceId
    })
    return readyResult.parse(answer).value.generation.id
  }
  return { directory, host, open, run, call, refresh }
}
