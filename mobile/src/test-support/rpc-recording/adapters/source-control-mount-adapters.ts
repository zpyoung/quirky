import type { MountAdapter } from '../recording-scenario'
import { operationModuleLoader } from '../operation-module-loader'
import { recordedCells, recordedOutcome } from '../recorded-sender'

const WORKTREE = 'repo42::/p'

/** Source-control senders that take a client, so no React host is needed. */
export function sourceControlMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'source-control.branch-base-ref': ({ client }) => {
      const resolve = modules.load<typeof import('../../../source-control/mobile-branch-base-ref')>(
        'mobile/src/source-control/mobile-branch-base-ref.ts'
      ).resolveMobileBranchCompareBaseRef
      return recordedOutcome('baseRef', 'unresolved', (args) =>
        resolve(client, String(args.workspace ?? WORKTREE))
      )
    },
    'source-control.git-history': ({ client }) => {
      const history = modules.load<typeof import('../../../source-control/mobile-git-history')>(
        'mobile/src/source-control/mobile-git-history.ts'
      )
      let rows: unknown = 'unloaded'
      return {
        action: () =>
          history.fetchMobileGitHistory(client, WORKTREE).then((result) => {
            rows = history.mapMobileCommitRows(result, Date.now())
            return rows
          }),
        state: () => ({ rows }),
        dispose: () => {}
      }
    },
    'source-control.commit-message': ({ client }) => {
      const ai = modules.load<typeof import('../../../source-control/mobile-commit-message-ai')>(
        'mobile/src/source-control/mobile-commit-message-ai.ts'
      )
      return recordedCells({ generated: 'ungenerated' }, (keep, name) =>
        name === 'cancel'
          ? ai.cancelMobileCommitMessage(client, WORKTREE)
          : keep('generated', ai.requestMobileCommitMessage(client, WORKTREE))
      )
    },
    'source-control.pr-link': ({ client }) => {
      const link = modules.load<typeof import('../../../source-control/mobile-pr-link')>(
        'mobile/src/source-control/mobile-pr-link.ts'
      )
      return recordedCells({ outcome: 'unlinked', linkedPR: 'unread' }, (keep, name) => {
        if (name === 'read') {
          return keep('linkedPR', link.fetchWorktreeLinkedPR(client, WORKTREE))
        }
        const request =
          name === 'unlink'
            ? link.unlinkMobilePr(client, WORKTREE)
            : name === 'link-review'
              ? link.linkMobileHostedReview(client, WORKTREE, 'gitlab', 12, {
                  baseRef: ' origin/release '
                })
              : link.linkMobilePr(client, WORKTREE, 12)
        return keep('outcome', request)
      })
    },
    'source-control.session-diff-reveal': ({ client }) => {
      const reveal = modules.load<
        typeof import('../../../source-control/reveal-mobile-source-control-session-diff')
      >(
        'mobile/src/source-control/reveal-mobile-source-control-session-diff.ts'
      ).revealMobileSourceControlSessionDiff
      let result: unknown = 'unrevealed'
      let current = true
      return {
        action(name, args) {
          if (name === 'cancel') {
            current = false
            return
          }
          return reveal({
            client,
            worktreeId: WORKTREE,
            relativePath: 'src/app.ts',
            tabMode: args.tabMode === 'edit' ? 'edit' : 'diff',
            staged: args.staged === true,
            isCurrent: () => current
          }).then((value) => {
            result = value
            return value
          })
        },
        state: () => ({ result }),
        dispose: () => {}
      }
    }
  }
}
