import type {
  GraphQLCheckRunContext,
  GraphQLCheckSuite,
  GraphQLStatusCheckContext
} from './pr-checks-graphql-query'

type ActionsCheckRun = { key: string; checkRunId: number; workflowRunId: number; suiteId: number }

function isCheckRunContext(context: GraphQLStatusCheckContext): context is GraphQLCheckRunContext {
  return context.__typename === 'CheckRun'
}

function actionsCheckRun(context: GraphQLStatusCheckContext): ActionsCheckRun | null {
  if (!isCheckRunContext(context)) {
    return null
  }
  const run = context
  const workflowRun = run.checkSuite?.workflowRun
  const workflowId = workflowRun?.workflow?.databaseId
  if (
    typeof run.databaseId !== 'number' ||
    typeof run.checkSuite?.databaseId !== 'number' ||
    typeof workflowRun?.databaseId !== 'number' ||
    typeof workflowId !== 'number'
  ) {
    return null
  }
  return {
    // Like `gh pr checks` (workflow, event, check name), but by workflow id, not name.
    key: JSON.stringify([workflowId, workflowRun.event ?? '', run.name ?? '']),
    checkRunId: run.databaseId,
    workflowRunId: workflowRun.databaseId,
    suiteId: run.checkSuite.databaseId
  }
}

/** Drops Actions check runs whose workflow run was superseded by a newer run of the same check,
 *  e.g. by cancel-in-progress, along with their suites. Same-named jobs inside the newest
 *  workflow run all stay. */
export function withoutSupersededCheckRuns(
  contexts: GraphQLStatusCheckContext[],
  suites: GraphQLCheckSuite[]
): { contexts: GraphQLStatusCheckContext[]; suites: GraphQLCheckSuite[] } {
  const runs = contexts.map(actionsCheckRun)
  const newest = new Map<string, ActionsCheckRun>()
  for (const run of runs) {
    if (run && run.checkRunId > (newest.get(run.key)?.checkRunId ?? -1)) {
      newest.set(run.key, run)
    }
  }
  const supersededSuites = new Set<number>()
  const kept = contexts.filter((_, index) => {
    const run = runs[index]
    if (!run || newest.get(run.key)?.workflowRunId === run.workflowRunId) {
      return true
    }
    // Why: a dropped suite would otherwise look run-less and could read as pending approval.
    supersededSuites.add(run.suiteId)
    return false
  })
  return {
    contexts: kept,
    suites: suites.filter(
      (suite) => typeof suite.databaseId !== 'number' || !supersededSuites.has(suite.databaseId)
    )
  }
}
