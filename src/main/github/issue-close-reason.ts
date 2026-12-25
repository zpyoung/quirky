import { z } from 'zod'
import type { GitHubIssueCloseReason } from '../../shared/issue-mutation-types'
import type { GhExecOptions } from '../git/command-runner/gh-exec-file'
import { ghExecFileAsync } from './gh-utils'

const node = z.object({ id: z.string() })
const issueIdsReply = z.object({
  data: z.object({ repository: z.object({ issue: node, duplicate: node.optional() }) })
})
const closeIssueReply = z.object({
  data: z.object({
    closeIssue: z.object({
      issue: z.object({ stateReason: z.string().nullish(), duplicateOf: node.nullish() })
    })
  })
})

type IssueClose = {
  owner: string
  repo: string
  number: number
  stateReason: GitHubIssueCloseReason
  duplicateOf?: number
}

/**
 * Closes an issue, or changes why it was closed. `gh issue close` can't do the latter: it exits 0
 * without applying the reason when the issue is already closed.
 * Spawns gh twice; the caller holds the gh slot and classifies failures.
 */
export async function closeIssueWithReason(
  { owner, repo, number, stateReason, duplicateOf }: IssueClose,
  ghOptions: GhExecOptions
): Promise<void> {
  const isDuplicate = stateReason === 'duplicate'
  if (isDuplicate && duplicateOf === undefined) {
    throw new Error('Duplicate target issue number is required.')
  }
  const lookupQuery = `query($owner: String!, $repo: String!, $number: Int!${isDuplicate ? ', $duplicateOf: Int!' : ''}) {
    repository(owner: $owner, name: $repo) {
      issue(number: $number) { id }
      ${isDuplicate ? 'duplicate: issue(number: $duplicateOf) { id }' : ''}
    }
  }`
  const lookup = await ghExecFileAsync(
    [
      'api',
      'graphql',
      '-f',
      `query=${lookupQuery}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `repo=${repo}`,
      '-F',
      `number=${number}`,
      ...(isDuplicate ? ['-F', `duplicateOf=${duplicateOf}`] : [])
    ],
    ghOptions
  )
  const { issue, duplicate } = issueIdsReply.parse(JSON.parse(lookup.stdout)).data.repository

  // Older GHES schemas have no duplicate fields, so only a duplicate close may name them.
  const closeMutation = `mutation($issueId: ID!, $stateReason: IssueClosedStateReason!${isDuplicate ? ', $duplicateIssueId: ID!' : ''}) {
    closeIssue(input: { issueId: $issueId, stateReason: $stateReason${isDuplicate ? ', duplicateIssueId: $duplicateIssueId' : ''} }) {
      issue { ${isDuplicate ? 'duplicateOf { id }' : 'stateReason'} }
    }
  }`
  const expectedReason = stateReason.toUpperCase()
  const close = await ghExecFileAsync(
    [
      'api',
      'graphql',
      '-f',
      `query=${closeMutation}`,
      '-f',
      `issueId=${issue.id}`,
      '-f',
      `stateReason=${expectedReason}`,
      ...(duplicate ? ['-f', `duplicateIssueId=${duplicate.id}`] : [])
    ],
    ghOptions
  )
  const closed = closeIssueReply.parse(JSON.parse(close.stdout)).data.closeIssue.issue
  const applied = isDuplicate
    ? closed.duplicateOf?.id === duplicate?.id
    : closed.stateReason === expectedReason
  if (!applied) {
    throw new Error('GitHub did not apply the new close reason.')
  }
}
