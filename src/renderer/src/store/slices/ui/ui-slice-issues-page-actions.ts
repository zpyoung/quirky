import type { TopLevelView } from '../../../../../shared/ui-chrome-types'
import type { UISliceSet } from './ui-slice-contract'
import type { UISliceIssuesPage } from './ui-slice-contract-issues-page'

type PageBackTarget = Exclude<TopLevelView, 'issues' | 'ledger'>

export function createUiIssuesPageActions(set: UISliceSet): UISliceIssuesPage {
  return {
    previousViewBeforeIssues: 'terminal',
    issuesPageData: {},
    openIssuesPage: (data = {}) =>
      set((state) => {
        const view = state.activeView
        const previousViewBeforeIssues: PageBackTarget =
          view === 'issues' || view === 'ledger' ? state.previousViewBeforeIssues : view
        return { activeView: 'issues', previousViewBeforeIssues, issuesPageData: data }
      }),
    closeIssuesPage: () =>
      set((state) => ({
        activeView:
          state.desktopDockSlots !== undefined ? 'terminal' : state.previousViewBeforeIssues
      }))
  }
}
