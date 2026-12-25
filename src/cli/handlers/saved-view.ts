import type {
  WorkspaceViewListResult,
  WorkspaceViewShowResult,
  WorkspaceViewSummary
} from '../../shared/workspace-view/workspace-view-listing'
import type { CommandHandler } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime-client'
import { callWorkspaceView, describeMissingViewTags } from '../workspace-view-request'
import { VIEW_HANDLERS } from './view'

function formatViewRow(view: WorkspaceViewSummary): string {
  return `${view.id}\t${view.name}\t${view.kind}${view.starred ? '\tstarred' : ''}`
}

function formatView(view: WorkspaceViewSummary): string {
  const settings = Object.entries({
    groupBy: view.groupBy,
    sortBy: view.sortBy,
    ...view.filters,
    ...view.activityFilters
  }).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
  return [
    formatViewRow(view),
    ...settings,
    ...describeMissingViewTags(view).map((line) => `note: ${line}`)
  ].join('\n')
}

export const SAVED_VIEW_HANDLERS: Record<string, CommandHandler> = {
  'view list': async ({ client, json }) => {
    const result = await callWorkspaceView<WorkspaceViewListResult>(client, 'workspaceView.list')
    printResult(result, json, ({ views }) => views.map(formatViewRow).join('\n'))
  },
  'view show': async (context) => {
    const { flags, client, json } = context
    // Why: `view show --id` was an alias of `view get`, and agents in a chat still run it.
    if (flags.has('id')) {
      if (flags.has('view')) {
        throw new RuntimeClientError(
          'invalid_argument',
          'Pass a saved view, or --id for a chat view, not both.'
        )
      }
      return VIEW_HANDLERS['view get'](context)
    }
    const result = await callWorkspaceView<WorkspaceViewShowResult>(client, 'workspaceView.show', {
      view: getRequiredStringFlag(flags, 'view')
    })
    printResult(result, json, ({ view }) => formatView(view))
  }
}
