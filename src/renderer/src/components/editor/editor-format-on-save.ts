import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import {
  getRelativePathInsideWorktree,
  withSshMutationExpectation
} from '@/runtime/runtime-file-routing'
import { toRuntimeWorktreeSelector } from '@/runtime/runtime-worktree-selector'
import { assertRemoteWriteFitsOneRequest } from '@/runtime/runtime-file-mutation-client'
import type { RuntimeFileOperationArgs } from '@/runtime/runtime-file-client-types'
import type { OpenFile } from '@/store/slices/editor'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import {
  SSH_FORMATTER_UNSUPPORTED_MESSAGE,
  type EditorFormatResult
} from '../../../../shared/editor-formatter'
import type { AppStoreApi } from './editor-save-queue'
import type { EditorSaveTrigger } from './editor-save-disk-precondition'
import { adoptEditorSaveText } from './editor-save-text-transform'

// Hosts that predate files.formatText; asked once per session so every save doesn't toast.
const hostsWithoutFormatter = new Set<string>()
const sshFormatterNoticeByFile = new Set<string>()

function formatterHostKey(context: RuntimeFileOperationArgs): string {
  return context.target.kind === 'environment'
    ? `environment:${context.target.environmentId}`
    : `local:${context.connectionId ?? ''}`
}

export function resetEditorFormatterSupportForTests(): void {
  hostsWithoutFormatter.clear()
  sshFormatterNoticeByFile.clear()
}

export function editorFormatOnSave(
  store: AppStoreApi,
  file: OpenFile,
  context: RuntimeFileOperationArgs,
  trigger: EditorSaveTrigger,
  text: string,
  assertCurrent: () => void
): Promise<string> | null {
  const worktreeId = context.worktreeId
  if (
    store.getState().settings?.editorFormatOnSave !== true ||
    trigger === 'restart' ||
    !worktreeId
  ) {
    return null
  }
  const relativePath = getRelativePathInsideWorktree(context.worktreePath, file.filePath)
  if (relativePath === null) {
    return null
  }
  const hostKey = formatterHostKey(context)
  if (hostsWithoutFormatter.has(hostKey)) {
    return null
  }
  const recordId = editorBufferIdOfView(store.getState(), file.id)
  return (async () => {
    let result: EditorFormatResult
    try {
      if (context.target.kind === 'environment') {
        assertRemoteWriteFitsOneRequest(text)
      }
      result = await callRuntimeRpc<EditorFormatResult>(
        context.target,
        'files.formatText',
        withSshMutationExpectation(context, {
          worktree: toRuntimeWorktreeSelector(worktreeId),
          relativePath,
          content: text
        }),
        {
          timeoutMs: 15_000,
          beforeSend: assertCurrent
        }
      )
    } catch (error) {
      assertCurrent()
      if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
        hostsWithoutFormatter.add(hostKey)
        return text
      }
      if (
        error instanceof RuntimeRpcCallError &&
        error.message === SSH_FORMATTER_UNSUPPORTED_MESSAGE
      ) {
        const noticeKey = JSON.stringify([hostKey, context.connectionId, file.filePath])
        if (sshFormatterNoticeByFile.has(noticeKey)) {
          return text
        }
        sshFormatterNoticeByFile.add(noticeKey)
      }
      toast.error(
        translate(
          'components.editor.formatOnSave.failed',
          'Could not format {{file}}. Saving without formatting: {{reason}}',
          {
            file: file.relativePath,
            reason: error instanceof Error ? error.message : String(error)
          }
        ),
        { id: `format-on-save:${file.id}` }
      )
      return text
    }
    assertCurrent()
    return result.kind === 'formatted'
      ? adoptEditorSaveText(store, recordId, text, result.text, assertCurrent)
      : text
  })()
}
