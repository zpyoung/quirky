import type {
  GitLabAssignableUser,
  GitLabWorkItem,
  GitLabWorkItemDetails
} from '../../../src/shared/gitlab-types'

export const mrDescription = 'Cap the retry window so a delayed job cannot block the next dispatch.'
export const reviewFile = 'src/dispatch/retry.ts'
export const users: GitLabAssignableUser[] = [
  { id: 31, username: 'ren', name: 'Ren Ito', avatarUrl: '' },
  { id: 32, username: 'sam', name: 'Sam Vale', avatarUrl: '' }
]

export function createReviewDetails(
  requests: GitLabWorkItem[],
  projectUrl: string,
  {
    includeFiles,
    includeComments,
    includePipeline
  }: {
    includeFiles: boolean
    includeComments: boolean
    includePipeline: boolean
  }
): [number, GitLabWorkItemDetails][] {
  const files: GitLabWorkItemDetails['files'] = includeFiles
    ? [
        {
          path: reviewFile,
          status: 'modified',
          additions: 1,
          deletions: 1,
          isBinary: false,
          diff: '@@ -11,2 +11,2 @@\n export function retryDelay(attempt) {\n-  return attempt * 1000\n+  return Math.min(attempt * 1000, 5000)'
        }
      ]
    : []
  return requests.map((item): [number, GitLabWorkItemDetails] => [
    item.number,
    {
      item,
      body: mrDescription,
      comments: includeComments
        ? [
            {
              id: 1,
              author: 'ren',
              authorAvatarUrl: '',
              createdAt: item.updatedAt,
              url: `${item.url}#note_1`,
              body: 'Can we keep the retry window below five seconds?',
              path: reviewFile,
              line: 12,
              threadId: 'retry-window',
              isResolved: false
            }
          ]
        : [],
      baseSha: 'a'.repeat(40),
      startSha: 'b'.repeat(40),
      headSha: 'c'.repeat(40),
      files,
      reviewers: users.slice(0, 1),
      approvalState: {
        approvalsRequired: 1,
        approvalsLeft: 1,
        approvedBy: [],
        rules: [{ id: 1, name: 'Dispatch maintainers', approvalsRequired: 1, approved: false }]
      },
      ...(includePipeline
        ? {
            pipeline: { id: 300, status: 'failed' },
            pipelineJobs: [
              {
                id: 301,
                name: 'unit-tests',
                stage: 'test',
                status: 'failed',
                duration: 78,
                webUrl: `${projectUrl}/-/jobs/301`,
                finishedAt: item.updatedAt
              },
              {
                id: 302,
                name: 'bundle',
                stage: 'build',
                status: 'success',
                duration: 22,
                webUrl: `${projectUrl}/-/jobs/302`,
                finishedAt: item.updatedAt
              }
            ]
          }
        : {})
    }
  ])
}
