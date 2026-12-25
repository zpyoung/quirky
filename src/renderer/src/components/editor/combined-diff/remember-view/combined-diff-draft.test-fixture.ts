import {
  claimCombinedDiffView,
  releaseCombinedDiffView,
  rememberCombinedDiffView
} from './combined-diff-view-cache'

/** Leaves the unsaved section edit a View all changes tab keeps after it closes. */
export function rememberCombinedDiffDraft(
  viewKey: string,
  rootPath: string,
  path: string,
  worktreeId = 'workspace'
): void {
  const lease = claimCombinedDiffView(viewKey, worktreeId, undefined, { rootPath })
  rememberCombinedDiffView(lease, {
    view: {
      entrySignature: 'one',
      gitStatusSignature: '',
      sections: [
        {
          key: `unstaged:${path}`,
          path,
          status: 'modified',
          area: 'unstaged',
          originalContent: 'base',
          modifiedContent: 'draft',
          collapsed: false,
          loading: false,
          dirty: true,
          diffResult: null,
          largeDiffRenderLimit: null
        }
      ],
      sectionHeights: {},
      loadedIndices: [0]
    }
  })
  releaseCombinedDiffView(lease)
}
