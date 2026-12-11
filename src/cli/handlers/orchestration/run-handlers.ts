import type { CommandHandler } from '../../dispatch'
import { printResult } from '../../format'
import { getPresentStringFlag, getRequiredStringFlag } from '../../flags'
import { getOptionalPositiveIntegerValueFlag } from './numeric-flags'
import { ORCHESTRATION_RUN_PAGE_LIMIT } from '../../../shared/orchestration-run-pagination'
import type { RemovedOrchestrationWork } from '../../../shared/orchestration-removed-work'
import { callOrchestrationMutation } from './mutation-request'
import { resolveCoordinatorTerminalHandle } from './terminal-identity'
import { compactOrchestrationText } from './compact-output'

export const ORCHESTRATION_RUN_HANDLERS: Record<string, CommandHandler> = {
  'orchestration run-create': async ({ flags, client, cwd, json }) => {
    const from = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await callOrchestrationMutation<{
      run: { id: string; objective: string; consumer_generation: number }
    }>(client, flags, 'orchestration.runCreate', {
      objective: getRequiredStringFlag(flags, 'objective'),
      from
    })
    printResult(result, json, (r) => `Run ${r.run.id} created and bound: ${r.run.objective}`)
  },

  'orchestration run-use': async ({ flags, client, cwd, json }) => {
    const from = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await callOrchestrationMutation<{
      run: { id: string; objective: string; consumer_generation: number }
    }>(client, flags, 'orchestration.runUse', {
      id: getRequiredStringFlag(flags, 'id'),
      from,
      ...(flags.has('takeover-legacy') ? { takeoverLegacy: true } : {})
    })
    printResult(result, json, (r) => `Using Run ${r.run.id}: ${r.run.objective}`)
  },

  'orchestration run-current': async ({ flags, client, cwd, json }) => {
    const from = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await client.call<{
      run: { id: string; objective: string } | null
    }>('orchestration.runCurrent', { from })
    printResult(result, json, (r) =>
      r.run
        ? `${r.run.id} ${r.run.objective}`
        : `No Run is bound to this ${from === undefined ? 'session' : 'terminal'}.`
    )
  },

  'orchestration run-list': async ({ flags, client, json }) => {
    const result = await client.call<{
      runs: { id: string; objective: string; legacy: number }[]
      nextCursor: string | null
    }>('orchestration.runList', {
      limit: getOptionalPositiveIntegerValueFlag(flags, 'limit') ?? ORCHESTRATION_RUN_PAGE_LIMIT,
      cursor: getPresentStringFlag(flags, 'cursor')
    })
    const output = flags.has('full')
      ? result
      : {
          ...result,
          result: {
            ...result.result,
            runs: result.result.runs.map(({ id, legacy, objective }) => ({
              id,
              legacy,
              objective: compactOrchestrationText(objective)
            }))
          }
        }
    printResult(output, json, (r) => {
      const rows =
        r.runs.length === 0
          ? 'No Runs found.'
          : r.runs
              .map(
                (run) => `${run.id}${run.legacy ? ' [legacy, inspect only]' : ''} ${run.objective}`
              )
              .join('\n')
      return r.nextCursor ? `${rows}\nMore Runs: --cursor ${r.nextCursor}` : rows
    })
  },

  'orchestration run-show': async ({ flags, client, json }) => {
    const showRemoved = flags.has('removed')
    const result = await client.call<{
      run: {
        id: string
        objective: string
        consumer_generation: number
        legacy: number
        created_at: string
      }
      removed?: RemovedOrchestrationWork
    }>('orchestration.runShow', {
      id: getRequiredStringFlag(flags, 'id'),
      ...(showRemoved ? { removed: true } : {})
    })
    printResult(result, json, ({ run, removed }) => {
      const header =
        `${run.id}${run.legacy ? ' [legacy, inspect only]' : ''} ${run.objective}\n` +
        `consumer generation ${run.consumer_generation}; created ${run.created_at}`
      if (!showRemoved) {
        return header
      }
      if (!removed) {
        return `${header}\nThis host does not report work removed by reset.`
      }
      return [
        header,
        `Removed by reset --tasks: ${removed.tasks} tasks, ${removed.dispatches} Dispatches`,
        ...removed.recent.map(({ removedAt, kind, id }) => `${removedAt} ${kind} ${id}`)
      ].join('\n')
    })
  }
}
