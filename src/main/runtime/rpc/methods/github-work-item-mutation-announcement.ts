import { desktopRendererWebContentsId } from '../../../../shared/desktop-renderer-connection'
import type { RpcContext } from '../core'
import type { RuntimeRepoSelector } from '../../runtime-repo-selector'

/** Passes `result` through after telling this machine's window about a change that succeeded. */
export async function announceGitHubMutation<TResult extends boolean | { ok: boolean }>(
  { runtime, connectionId }: RpcContext,
  repo: RuntimeRepoSelector,
  item: { type: 'issue' | 'pr'; number: number },
  result: TResult
): Promise<TResult> {
  if (typeof result === 'boolean' ? result : result.ok) {
    await runtime.announceGitHubWorkItemMutation(
      repo,
      item.type,
      item.number,
      desktopRendererWebContentsId(connectionId)
    )
  }
  return result
}
