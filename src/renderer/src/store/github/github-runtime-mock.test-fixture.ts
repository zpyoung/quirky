import {
  localRuntimeApi,
  type LocalRuntimeMethods
} from '../../runtime/local-runtime-call.test-fixture'

const GITHUB_METHOD_STUBS = {
  'github.issue': 'issue',
  'github.listWorkItems': 'listWorkItems',
  'github.countWorkItems': 'countWorkItems',
  'github.prChecks': 'prChecks',
  'github.prCheckDetails': 'prCheckDetails',
  'github.prComments': 'prComments',
  'github.addIssueComment': 'addIssueComment',
  'github.addPRReviewCommentReply': 'addPRReviewCommentReply',
  'github.setPRCommentReaction': 'setPRCommentReaction',
  'github.resolveReviewThread': 'resolveReviewThread',
  'github.project.viewTable': 'getProjectViewTable',
  'github.project.updateItemField': 'updateProjectItemField',
  'github.project.clearItemField': 'clearProjectItemField',
  'github.project.updateIssueBySlug': 'updateIssueBySlug',
  'github.project.updatePullRequestBySlug': 'updatePullRequestBySlug',
  'github.project.updateIssueTypeBySlug': 'updateIssueTypeBySlug'
} as const

/**
 * This machine's runtime for the GitHub slice: each `github.*` method is answered by the stub named
 * for it, which receives the method's params. `stubs` is read per call so a test can swap one.
 */
export function localGitHubRuntimeApi(stubs: () => object): ReturnType<typeof localRuntimeApi> {
  const methods: LocalRuntimeMethods = {}
  for (const [method, name] of Object.entries(GITHUB_METHOD_STUBS)) {
    methods[method] = (params: unknown) => {
      const stub: unknown = Reflect.get(stubs(), name)
      if (typeof stub !== 'function') {
        throw new Error(`no stub for ${method}`)
      }
      return Reflect.apply(stub, undefined, [params])
    }
  }
  return localRuntimeApi(methods)
}
