import markup from '../../../plugins/evaluations/src/ui/evaluations.html?raw'
import styles from '../../../plugins/evaluations/src/ui/evaluations.css?inline'
import script from '../../../plugins/evaluations/src/ui/evaluations.js?inline'
import { commandsInvokeParams } from '../../../src/shared/plugins/plugin-host-api'
import { createPluginPanelRender } from '../plugin-panel'
import {
  createEvaluationsData,
  evaluationDestinations,
  evaluationRunId,
  type EvaluationScenario
} from './Evaluations-data'

type EvaluationSection =
  | 'runs'
  | 'outcomes'
  | 'work'
  | 'datasets'
  | 'reviewers'
  | 'experiments'
  | 'improvements'

export type EvaluationsArgs = {
  section: EvaluationSection
  scenario: EvaluationScenario
  runId?: string
  filter?: { status: 'completed' | 'running' | 'stopped' }
}

const content = `<style>${styles}</style>${markup}<script>${script}</script>`

function panelRender(openButtons: readonly string[] = []) {
  // The persisted view addresses top-level sections only. For a nested entry, use the same
  // buttons as a reader once the restored section renders, then stop observing.
  const nestedContent =
    openButtons.length === 0
      ? ''
      : `<script>
    (() => {
      const root = document.getElementById('view-root');
      const path = ${JSON.stringify(openButtons)};
      const observer = new MutationObserver(() => {
        const entry = root.querySelector('button[data-focus="' + CSS.escape(path[0]) + '"]');
        if (entry) {
          path.shift();
          if (path.length === 0) observer.disconnect();
          entry.click();
        }
      });
      observer.observe(root, { childList: true, subtree: true });
    })();
  </script>`
  return createPluginPanelRender<EvaluationsArgs>({
    title: 'Evaluations',
    content: content + nestedContent,
    createSession(environment, { section, scenario, runId, filter }) {
      const { projectKey, invoke } = createEvaluationsData(environment, scenario)
      const restore = section !== 'runs' || runId !== undefined || filter !== undefined
      return {
        async callPanelAction({ action, params }) {
          if (action !== 'commands.invoke') {
            return {
              ok: false,
              code: 'unavailable',
              error: 'This action requires the desktop host.'
            }
          }
          const { id, args } = commandsInvokeParams.parse(params)
          return invoke(id, args)
        },
        ...(restore && {
          onLoad: (panelWindow: Window) =>
            panelWindow.postMessage(
              {
                type: 'quirky.view.restore',
                version: 1,
                value: { projectKey, section, runId, filter }
              },
              '*'
            )
        })
      }
    }
  })
}

export const renderEvaluations = panelRender()
export const runDetailArgs = { runId: evaluationRunId }

export const renderEvaluationSearches = panelRender(['searches'])
export const renderEvaluationSearchPlan = panelRender(['searches', 'search:search-artifacts'])
export const renderEvaluationDatasetCase = panelRender(['case:case-artifacts'])
export const renderEvaluationWorkTask = panelRender(['work:work-214'])
export const renderEvaluationIssueOutcome = panelRender(['issue:release-214'])
export const renderEvaluationReviewerComparison = panelRender(['review:review-artifacts'])
export const renderEvaluationExperiment = panelRender(['experiment:experiment-artifacts'])
export const renderEvaluationProposal = panelRender(['proposal:proposal-artifacts'])

export const renderEvaluationLoops = panelRender(['loops'])
export const renderEvaluationLoopDetail = panelRender(['loops', evaluationDestinations.loop])
export const renderEvaluationVerification = panelRender(['checks'])
export const renderEvaluationVerificationObjection = panelRender([
  'checks',
  evaluationDestinations.objection
])
export const renderEvaluationTradeoffs = panelRender(['tradeoffs'])
export const renderEvaluationTradeoffDetail = panelRender([
  'tradeoffs',
  evaluationDestinations.frontier
])
export const renderEvaluationTradeoffEntry = panelRender([
  'tradeoffs',
  evaluationDestinations.frontier,
  evaluationDestinations.frontierEntry
])
export const renderEvaluationDeployments = panelRender(['deployments'])
export const renderEvaluationDeploymentDetail = panelRender([
  'deployments',
  evaluationDestinations.deployment
])
export const renderEvaluationSelection = panelRender(['selection'])
