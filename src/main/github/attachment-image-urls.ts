import { z } from 'zod'
import {
  githubAttachmentIdsInMarkdown,
  githubSignedAttachmentImageId,
  type GitHubAttachmentImageUrls
} from '../../shared/github/attachment-images'
import { ghExecFileAsync } from './gh-utils'
import type { GitHubApiRepository, GitHubRepoExecOptions } from './github-api-repository'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from './rate-limit'

const MAX_BODIES_PER_QUERY = 24
const MAX_ASSETS_PER_BODY = 24
const MAX_REVIEW_ASSETS = 64
const QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    id
    ... on Issue { bodyHTML }
    ... on IssueComment { bodyHTML }
    ... on PullRequest { bodyHTML }
    ... on PullRequestReview { bodyHTML }
    ... on PullRequestReviewComment { bodyHTML }
  }
}`
const reply = z.object({
  data: z.object({
    nodes: z.array(
      z
        .object({
          id: z.string(),
          bodyHTML: z.string().nullish()
        })
        .nullable()
    )
  })
})

function markdownAttachmentIds(body: string): Set<string> | undefined {
  let ids: Set<string> | undefined
  for (const id of githubAttachmentIdsInMarkdown(body)) {
    ids ??= new Set()
    ids.add(id)
    if (ids.size >= MAX_ASSETS_PER_BODY) {
      return ids
    }
  }
  return ids
}

function renderedImageUrls(
  ids: Set<string>,
  html: string,
  maxAssets: number
): GitHubAttachmentImageUrls | undefined {
  let images: GitHubAttachmentImageUrls | undefined
  let count = 0
  for (const [tag] of html.matchAll(/<img\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    for (const [, attr, doubleQuoted, singleQuoted] of tag.matchAll(
      /\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
    )) {
      if (attr.toLowerCase() !== 'src') {
        continue
      }
      const src = (doubleQuoted ?? singleQuoted).replace(/&(?:amp|#38|#x26);/gi, '&')
      const id = githubSignedAttachmentImageId(src)
      if (id && ids.has(id) && !images?.[id]) {
        images ??= {}
        images[id] = src
        if (++count >= Math.min(ids.size, maxAssets)) {
          return images
        }
      }
      break
    }
  }
  return images
}

type MarkdownTarget = { nodeId: string | null | undefined; body: string | null | undefined }

// The provider's HTML is never rendered or disk-cached; only fixed-host image URLs leave this read.
export async function getGitHubAttachmentImageUrls(
  targets: Iterable<MarkdownTarget>,
  repository: GitHubApiRepository,
  ghOptions: GitHubRepoExecOptions
): Promise<Map<string, GitHubAttachmentImageUrls> | undefined> {
  let candidates: Map<string, Set<string>> | undefined
  for (const { nodeId, body } of targets) {
    if (nodeId && body) {
      const ids = markdownAttachmentIds(body)
      if (ids) {
        candidates ??= new Map()
        candidates.set(nodeId, ids)
      }
    }
  }
  if (!candidates) {
    return undefined
  }
  let images: Map<string, GitHubAttachmentImageUrls> | undefined
  let remaining = MAX_REVIEW_ASSETS
  const keys = [...candidates.keys()]
  for (let offset = 0; offset < keys.length && remaining > 0; offset += MAX_BODIES_PER_QUERY) {
    if (repositoryRateLimitGuard(repository, 'graphql', ghOptions).blocked) {
      break
    }
    try {
      const requested = keys.slice(offset, offset + MAX_BODIES_PER_QUERY)
      noteRepositoryRateLimitSpend(repository, 'graphql', 1, ghOptions)
      const { stdout } = await ghExecFileAsync(['api', 'graphql', '--input', '-'], {
        ...ghOptions,
        timeout: 5_000,
        stdin: JSON.stringify({ query: QUERY, variables: { ids: requested } })
      })
      const parsed = reply.parse(JSON.parse(stdout))
      for (const node of parsed.data.nodes) {
        if (node?.bodyHTML && remaining > 0 && requested.includes(node.id)) {
          const ids = candidates.get(node.id)
          const urls = ids && renderedImageUrls(ids, node.bodyHTML, remaining)
          if (urls) {
            images ??= new Map()
            images.set(node.id, urls)
            remaining -= Object.keys(urls).length
          }
        }
      }
    } catch {
      // The original attachment link remains available when the optional media read fails.
      break
    }
  }
  return images
}
