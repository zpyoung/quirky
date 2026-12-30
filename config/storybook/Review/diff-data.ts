import type { OpenFile } from '@/store/slices/editor'
import type { GitDiffTextResult } from '../../../src/shared/git-diff-compare-types'
import type { GitStatusEntry } from '../../../src/shared/git-status-types'
import type { DiffComment } from '../../../src/shared/diff-comment-types'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import {
  MAX_RENDERED_DIFF_COMBINED_CHARACTERS,
  MAX_RENDERED_DIFF_LINES_PER_SIDE,
  type LargeDiffRenderLimit
} from '../../../src/shared/large-diff-render-limit'

export const workspacePath = '/storybook/review-sample'
export const worktreeId = 'storybook-review-sample'
export const samplePath = 'src/cache.conf'
export const originalContent = 'cache=memory\nttl=30\nlogging=quiet\n'
export const modifiedContent = 'cache=memory\nttl=60\nlogging=quiet\n'
export const stagedContent = 'cache=disk\nttl=30\nlogging=quiet\n'

export function reviewFile(relativePath: string, id: string): OpenFile {
  return {
    id,
    filePath: `${workspacePath}/${relativePath}`,
    relativePath,
    worktreeId,
    runtimeEnvironmentId: null,
    language: 'plaintext',
    isDirty: false,
    mode: 'edit'
  }
}

export function textDiff(original: string, modified: string): GitDiffTextResult {
  return {
    kind: 'text',
    originalContent: original,
    modifiedContent: modified,
    originalIsBinary: false,
    modifiedIsBinary: false
  }
}

export const oversizedDiff: LargeDiffRenderLimit = {
  limited: true,
  reason: 'line-count',
  lineCounts: { original: 410, modified: 145_001 },
  characterCount: 3_200_000,
  limits: {
    maxLinesPerSide: MAX_RENDERED_DIFF_LINES_PER_SIDE,
    maxCombinedCharacters: MAX_RENDERED_DIFF_COMBINED_CHARACTERS
  }
}

export const combinedEntries: GitStatusEntry[] = [
  { path: samplePath, status: 'modified', area: 'unstaged', added: 1, removed: 1 },
  { path: 'src/retry.conf', status: 'modified', area: 'staged', added: 1, removed: 1 }
]

export const sampleNote: DiffComment = {
  id: 'cache-review-note',
  worktreeId,
  filePath: samplePath,
  source: 'diff',
  lineNumber: 2,
  body: 'Explain why the cache lasts a full minute.',
  createdAt: Date.UTC(2026, 8, 8, 12),
  side: 'modified'
}

export const agentPatch = [
  `diff --git a/${samplePath} b/${samplePath}`,
  `--- a/${samplePath}`,
  `+++ b/${samplePath}`,
  '@@ -1,3 +1,3 @@',
  ' cache=memory',
  '-ttl=30',
  '+ttl=60',
  ' logging=quiet',
  ''
].join('\n')

export function rpcSuccess(result: unknown): RuntimeRpcResponse<unknown> {
  return { ok: true, id: 'review-story', _meta: { runtimeId: 'review-story' }, result }
}

export function rpcFailure(message: string): RuntimeRpcResponse<unknown> {
  return { ok: false, id: 'review-story', error: { code: 'unavailable', message } }
}

let pendingRuntimeRestore: (() => void) | undefined

export function installReviewRuntime(runtime: Partial<Window['api']['runtime']>): () => void {
  pendingRuntimeRestore?.()
  const descriptor = Object.getOwnPropertyDescriptor(window, 'api')
  const previousApi = window.api
  const api = { ...previousApi, runtime: { ...previousApi?.runtime, ...runtime } }
  Object.defineProperty(window, 'api', { configurable: true, value: api })
  const restore = (): void => {
    if (pendingRuntimeRestore !== restore) {
      return
    }
    pendingRuntimeRestore = undefined
    if (window.api !== api) {
      return
    }
    if (descriptor) {
      Object.defineProperty(window, 'api', descriptor)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
  return () => {
    // Keep the bridge available for the child's passive unmount and abort handlers.
    pendingRuntimeRestore = restore
    queueMicrotask(restore)
  }
}
