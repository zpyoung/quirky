import { z } from 'zod'
import type { RpcClient } from '../transport/rpc-client'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { fetchWorkItemDetails } from './github-pr-rpc'
import { parseWorkspaceKey, worktreeWorkspaceKey } from '../../../src/shared/workspace-scope'
import {
  nativeChatChipKey,
  type NativeChatChipTarget
} from '../../../src/shared/native-chat-chip-scan'
import type { GitHubWorkItemDetails } from '../../../src/shared/github/work-item-types'
import type { MobileMarkdownChipAssets } from '../components/mobile-markdown-chip-targets'
import type { MobileNativeChatChipOpeners } from './mobile-native-chat-controller-contract'

const MAX_CHIP_LOOKUPS_PER_BATCH = 24

type issuePrefixSet = ReadonlySet<string> | null

const nativeChatIssueGetRead = defineRpcOperation({
  name: 'mobile.issues.get',
  method: 'issues.get',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('issues.get', z.looseObject({ issue: z.looseObject({ id: z.string() }) }))
})

const nativeChatIssueSummaryRead = defineRpcOperation({
  name: 'mobile.issues.summary',
  method: 'issues.summary',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'issues.summary',
    z.looseObject({
      perProject: z.array(z.looseObject({ prefix: z.string() }))
    })
  )
})

const nativeChatCommitCompareRead = defineRpcOperation({
  name: 'mobile.git.commitCompare',
  method: 'git.commitCompare',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'git.commitCompare',
    z.looseObject({
      summary: z.looseObject({
        status: z.enum(['ready', 'invalid-commit', 'error']),
        commitOid: z.string().optional()
      })
    })
  )
})

/**
 * Resolves and opens issue, pull request and commit chips for one chat's workspace, on the
 * host that owns it. Issues resolve through Quirky issues; once the host names the workspace's
 * issue prefixes, only keys carrying one are looked up, so `UTF-8` costs no lookup, and a host
 * that cannot name them has every key looked up. Pull requests resolve through the worktree's
 * GitHub work item details, commits through commit compare, which rejects unknown and ambiguous
 * revisions. A folder workspace has no repository, so its pull request and commit mentions stay
 * text. A kind with no opener supplied by the route never resolves. Build one per workspace, so
 * answers for another workspace never land here.
 */
export function createMobileNativeChatChipAssets(args: {
  client: RpcClient
  worktreeId: string
  openers: MobileNativeChatChipOpeners
}): MobileMarkdownChipAssets {
  const { client, worktreeId, openers } = args
  const folder = parseWorkspaceKey(worktreeId)?.type === 'folder'
  const workspace = parseWorkspaceKey(worktreeId) ? worktreeId : worktreeWorkspaceKey(worktreeId)
  const issues = new Map<string, string>()
  const pullRequests = new Map<number, GitHubWorkItemDetails>()
  const commits = new Map<string, string>()
  let prefixes: Promise<issuePrefixSet> | null = null

  async function askIssuePrefixes(): Promise<issuePrefixSet> {
    try {
      const summary = await runRpcOperation(client, nativeChatIssueSummaryRead, {
        target: { workspace }
      })
      return new Set(summary.perProject.map((project) => project.prefix.toUpperCase()))
    } catch {
      return null
    }
  }

  /** The workspace's issue prefixes, asked once per answer; null when the host could not name
   *  them, and then the next batch asks again. */
  function issuePrefixes(): Promise<issuePrefixSet> {
    const asking = (prefixes ??= askIssuePrefixes())
    void asking.then((known) => {
      if (known === null && prefixes === asking) {
        prefixes = null
      }
    })
    return asking
  }

  async function resolveOne(target: NativeChatChipTarget): Promise<boolean> {
    if (target.kind === 'path') {
      return false
    }
    if (target.kind === 'issue') {
      if (!openers.issue) {
        return false
      }
      const known = await issuePrefixes()
      if (known && !known.has(target.key.slice(0, target.key.lastIndexOf('-')))) {
        return false
      }
      const detail = await runRpcOperation(client, nativeChatIssueGetRead, {
        id: target.key,
        target: { workspace }
      })
      if (detail.issue.id.toUpperCase() !== target.key) {
        return false
      }
      issues.set(target.key, detail.issue.id)
      return true
    }
    if (folder) {
      return false
    }
    if (target.kind === 'pr') {
      if (!openers.pr) {
        return false
      }
      const outcome = await fetchWorkItemDetails(client, worktreeId, {
        prNumber: target.number
      })
      if (!outcome.ok) {
        return false
      }
      const item = outcome.result
      if (!item || item.item.type !== 'pr' || item.item.number !== target.number) {
        return false
      }
      pullRequests.set(target.number, item)
      return true
    }
    if (!openers.commit) {
      return false
    }
    const compare = await runRpcOperation(client, nativeChatCommitCompareRead, {
      worktree: `id:${worktreeId}`,
      commitId: target.rev
    })
    if (compare.summary.status !== 'ready') {
      return false
    }
    const oid = compare.summary.commitOid
    if (!oid || !oid.toLowerCase().startsWith(target.rev)) {
      return false
    }
    commits.set(target.rev, oid.toLowerCase())
    return true
  }

  return {
    async resolveChips(targets) {
      const found: Record<string, boolean> = {}
      await Promise.all(
        targets.map(async (target, index) => {
          const key = nativeChatChipKey(target)
          try {
            found[key] = MAX_CHIP_LOOKUPS_PER_BATCH > index && (await resolveOne(target))
          } catch {
            found[key] = false
          }
        })
      )
      return found
    },
    openChip(target) {
      if (target.kind === 'issue') {
        const id = issues.get(target.key)
        if (id) {
          openers.issue?.({ kind: 'issue', id })
        }
        return
      }
      if (target.kind === 'pr') {
        const item = pullRequests.get(target.number)
        if (item) {
          openers.pr?.({ kind: 'pr', number: target.number, item })
        }
        return
      }
      if (target.kind === 'commit') {
        const oid = commits.get(target.rev)
        if (oid) {
          openers.commit?.({ kind: 'commit', rev: target.rev, oid })
        }
      }
    }
  }
}
