export type PRChecksConnectionKind = 'contexts' | 'suites'

/**
 * One page of the PR checks read. The first page selects both connections; continuation pages
 * select only the connection that still has pages, resumed from its cursor.
 */
export function prChecksRollupQuery(kind?: PRChecksConnectionKind, withWorkflowRun = true): string {
  const cursors = [
    ...(kind !== 'suites' ? ['$checksCursor: String'] : []),
    ...(kind !== 'contexts' ? ['$suitesCursor: String'] : [])
  ].join(', ')
  const contexts = `statusCheckRollup {
              contexts(first: 100, after: $checksCursor) {
                nodes {
                  __typename
                  ... on CheckRun {
                    databaseId
                    name
                    status
                    conclusion
                    detailsUrl
                    url
                    startedAt
                    completedAt
                    checkSuite {
                      databaseId
                      workflowRun {
                        databaseId
                        ${withWorkflowRun ? 'event workflow { databaseId }' : ''}
                      }
                    }
                  }
                  ... on StatusContext {
                    context
                    state
                    targetUrl
                    createdAt
                  }
                }
                pageInfo { hasNextPage endCursor }
              }
            }`
  const suites = `checkSuites(first: 100, after: $suitesCursor) {
              nodes {
                databaseId
                status
                conclusion
                url
                app {
                  name
                  slug
                }
              }
              pageInfo { hasNextPage endCursor }
            }`
  return `
query($owner: String!, $repo: String!, $pr: Int!, ${cursors}) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      headRefOid
      commits(last: 1) {
        nodes {
          commit {
            ${kind !== 'suites' ? contexts : ''}
            ${kind !== 'contexts' ? suites : ''}
          }
        }
      }
    }
  }
}
`
}

export type GraphQLPRChecksResponse = {
  data?: {
    repository?: {
      pullRequest?: {
        headRefOid?: string | null
        commits?: {
          nodes?: { commit?: GraphQLPRChecksCommit | null }[] | null
        } | null
      } | null
    } | null
  } | null
}

export type GraphQLPRChecksCommit = {
  statusCheckRollup?: {
    contexts?: {
      nodes?: GraphQLStatusCheckContext[] | null
      pageInfo?: GraphQLPageInfo | null
    } | null
  } | null
  checkSuites?: {
    nodes?: GraphQLCheckSuite[] | null
    pageInfo?: GraphQLPageInfo | null
  } | null
}

export type GraphQLPageInfo = { hasNextPage?: boolean | null; endCursor?: string | null }

export type GraphQLCheckRunContext = {
  __typename: 'CheckRun'
  databaseId?: number | null
  name?: string | null
  status?: string | null
  conclusion?: string | null
  detailsUrl?: string | null
  url?: string | null
  startedAt?: string | null
  completedAt?: string | null
  checkSuite?: {
    databaseId?: number | null
    workflowRun?: {
      databaseId?: number | null
      event?: string | null
      workflow?: { databaseId?: number | null } | null
    } | null
  } | null
}

export type GraphQLStatusContext = {
  __typename: 'StatusContext'
  context?: string | null
  state?: string | null
  targetUrl?: string | null
  createdAt?: string | null
}

export type GraphQLStatusCheckContext =
  | GraphQLCheckRunContext
  | GraphQLStatusContext
  | { __typename?: string | null }

export type GraphQLCheckSuite = {
  databaseId?: number | null
  status?: string | null
  conclusion?: string | null
  url?: string | null
  app?: { name?: string | null; slug?: string | null } | null
}

export type RestCheckRun = {
  id?: number
  name: string
  status: string
  conclusion: string | null
  html_url: string
  details_url: string | null
  started_at?: string | null
  completed_at?: string | null
}

export type RestCommitStatus = {
  context?: string
  state?: string
  target_url?: string | null
  created_at?: string | null
}

export type RestCheckSuite = {
  id?: number | null
  status: string | null
  conclusion: string | null
  app?: { name?: string | null; slug?: string | null } | null
}
