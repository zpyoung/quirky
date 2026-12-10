import { useRef } from 'react'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { getShortcutPlatform } from '@/hooks/useShortcutLabel'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { createBrowserUuid } from '@/lib/browser-uuid'
import {
  getClipboardEventText,
  getNativeClipboardChordCommand
} from '@/components/terminal-pane/terminal-clipboard-event-paste'
import { iterateBrowserTextInsertionChunks } from '../../../../../shared/browser-text-insertion-chunks'
import { keybindingMatchesAction } from '../../../../../shared/keybindings'
import { assertClipboardTextWithinLimitWithYield } from '../../../../../shared/clipboard-text'
import { isEditableKeyboardTarget } from '../host-guest/browser-keyboard'
import {
  getRemoteBrowserKeyboardShortcut,
  getRemoteBrowserKeypressKey,
  remoteBrowserInputMethodOwnsKey
} from './remote-browser-keyboard'
import {
  isRemoteBrowserInputOpenedDialogError,
  isRemoteBrowserPageMissingError
} from './remote-browser-stream-errors'
import type { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'
import type { RemoteBrowserOperationToken } from './remote-browser-stream-tokens'
import {
  buildRemoteClipboardCommandExpression,
  buildRemoteCutDeleteExpression,
  readRemoteClipboardCommandResult,
  type RemoteBrowserClipboardChord,
  type RemoteBrowserClipboardCommand
} from '../../../../../shared/remote-browser-clipboard-command'
import type { PageMenuActionResult } from '../../../../../shared/rpc-contract/browser-page-menu-params'
import type { BrowserPageEditCommand } from '../assemble-chrome/browser-page-context-menu-items'
import type {
  RemoteBrowserPaneNotice,
  RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'

type CopyWrite = { text: string }
type PageEditCommand = 'undo' | 'redo' | 'selectAll'
export type RunRemoteBrowserEditCommand = (
  command: BrowserPageEditCommand,
  requestId?: string
) => void

export type SendRemoteBrowserKeyboardInput = (input: { key: string } | { text: string }) => boolean

type RemoteKeyboardInput =
  | { method: 'browser.keypress'; key: string }
  | {
      method: 'browser.keyboardInsertText'
      text: string | null
      copyWriteAtPaste?: CopyWrite | null
      requestId?: string
    }
  | { method: 'pageEdit'; command: PageEditCommand; requestId?: string }
  | {
      method: 'clipboardCommand'
      command: RemoteBrowserClipboardCommand
      chord: RemoteBrowserClipboardChord | null
      fallbackKey?: string
      requestId?: string
    }

export function useRemoteBrowserPageKeyboard({
  pickerAvailable,
  runtimeTarget,
  lifecycle,
  runtimeWorktree,
  enqueueRemoteInput,
  createRemoteOperationToken,
  isCurrentRemoteOperationToken,
  closeMissingRemotePage,
  scheduleRemoteTabInfoRefresh,
  setPaneNotice,
  closeForPageInput,
  readSelectAfterKey
}: {
  pickerAvailable: boolean
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  lifecycle: RemoteBrowserStreamLifecycle
  runtimeWorktree: string
  enqueueRemoteInput: (operation: () => Promise<void>) => Promise<void>
  createRemoteOperationToken: (remotePageId?: string | null) => RemoteBrowserOperationToken | null
  isCurrentRemoteOperationToken: (token: RemoteBrowserOperationToken) => boolean
  closeMissingRemotePage: (remotePageId?: string | null) => void
  scheduleRemoteTabInfoRefresh: (token: RemoteBrowserOperationToken, delayMs?: number) => void
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
  closeForPageInput?: () => void
  readSelectAfterKey: (
    press: {
      target: RemoteBrowserRuntimeTarget
      pageId: string
      operationToken: RemoteBrowserOperationToken
    },
    key: string
  ) => Promise<void>
}): {
  handleRemoteScreenshotKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
  handleRemoteScreenshotPaste: (event: React.ClipboardEvent<HTMLElement>) => void
  handleRemoteTextInput: React.ReactEventHandler<HTMLTextAreaElement>
  sendRemoteKeyboardInput: SendRemoteBrowserKeyboardInput
  runRemoteEditCommand: RunRemoteBrowserEditCommand
} {
  const lastCopyWriteRef = useRef<CopyWrite | null>(null)

  /** Returns the chord to forward when the page script cannot reach the focused frame. */
  const runClipboardCommand = async (
    input: Extract<RemoteKeyboardInput, { method: 'clipboardCommand' }>,
    target: RemoteBrowserRuntimeTarget,
    params: { worktree: string; page: string },
    operationToken: RemoteBrowserOperationToken
  ): Promise<string | null> => {
    const rpcOptions = { timeoutMs: 15_000, suppressFeatureInteraction: true }
    const { command, requestId } = input
    const cutId = requestId ?? createBrowserUuid()
    const clipboard = requestId
      ? (
          await callRuntimeRpc<PageMenuActionResult>(
            target,
            'browser.pageMenu.action',
            { ...params, action: command, requestId },
            rpcOptions
          )
        ).clipboard
      : readRemoteClipboardCommandResult(
          await callRuntimeRpc(
            target,
            'browser.eval',
            {
              ...params,
              expression: buildRemoteClipboardCommandExpression(command, input.chord, cutId)
            },
            rpcOptions
          )
        )
    if (!clipboard || !isCurrentRemoteOperationToken(operationToken)) {
      return null
    }
    const { text, cutPending, forwardKeypress, tooLarge } = clipboard
    if (forwardKeypress && input.fallbackKey) {
      return input.fallbackKey
    }
    if (tooLarge || forwardKeypress) {
      setPaneNotice({
        kind: 'consequence',
        text: tooLarge
          ? translate(
              'browser.remote.selectionTooLargeToCopy',
              'The selection is too large to copy from a page streamed from the remote host.'
            )
          : translate(
              'browser.remote.frameClipboardUnavailable',
              'This frame does not allow clipboard access from the page menu.'
            )
      })
      return null
    }
    if (!text) {
      return null
    }
    // Why: the terminal write is verified, so a cut never deletes text that missed the clipboard.
    await (cutPending
      ? window.api.ui.writeTerminalClipboardText(text)
      : window.api.ui.writeClipboardText(text))
    lastCopyWriteRef.current = { text }
    // Why: delete only once the text is on our clipboard, so a failed write never loses it.
    if (cutPending && isCurrentRemoteOperationToken(operationToken)) {
      await (requestId
        ? callRuntimeRpc(
            target,
            'browser.pageMenu.action',
            { ...params, action: 'finishCut', requestId },
            rpcOptions
          )
        : callRuntimeRpc(
            target,
            'browser.eval',
            { ...params, expression: buildRemoteCutDeleteExpression(cutId) },
            rpcOptions
          ))
    }
    return null
  }

  const enqueueRemoteKeyboardInput = (input: RemoteKeyboardInput): boolean => {
    const target = runtimeTarget()
    const pageId = lifecycle.tokens.remotePage
    const operationToken = pageId ? createRemoteOperationToken(pageId) : null
    if (!target || !pageId || !operationToken) {
      return false
    }
    const params = { worktree: runtimeWorktree, page: pageId }
    const rpcOptions = { timeoutMs: 15_000, suppressFeatureInteraction: true }
    setPaneNotice(null)
    enqueueRemoteInput(async () => {
      if (!isCurrentRemoteOperationToken(operationToken)) {
        return
      }
      closeForPageInput?.()
      try {
        if (input.method === 'browser.keyboardInsertText') {
          // Why: a paste pressed before our queued copy finished carries the clipboard from before it.
          const lastCopyWrite = lastCopyWriteRef.current
          const pasteText =
            input.copyWriteAtPaste !== undefined &&
            lastCopyWrite &&
            lastCopyWrite !== input.copyWriteAtPaste
              ? lastCopyWrite.text
              : (input.text ?? (await window.api.ui.readClipboardText()))
          await assertClipboardTextWithinLimitWithYield(pasteText)
          // Why chunks: one request carrying a large paste would exceed the runtime socket's frame cap.
          for (const text of iterateBrowserTextInsertionChunks(pasteText)) {
            if (!isCurrentRemoteOperationToken(operationToken)) {
              return
            }
            await (input.requestId
              ? callRuntimeRpc(
                  target,
                  'browser.pageMenu.action',
                  { ...params, action: 'pasteText', requestId: input.requestId, text },
                  rpcOptions
                )
              : callRuntimeRpc(
                  target,
                  'browser.keyboardInsertText',
                  { ...params, text },
                  rpcOptions
                ))
          }
          return
        }
        if (!isCurrentRemoteOperationToken(operationToken)) {
          return
        }
        if (input.method === 'pageEdit') {
          await (input.requestId
            ? callRuntimeRpc(
                target,
                'browser.pageMenu.action',
                { ...params, action: input.command, requestId: input.requestId },
                rpcOptions
              )
            : callRuntimeRpc(
                target,
                'browser.eval',
                { ...params, expression: buildRemotePageEditExpression(input.command) },
                rpcOptions
              ))
          return
        }
        const key =
          input.method === 'clipboardCommand'
            ? await runClipboardCommand(input, target, params, operationToken)
            : input.key
        if (!key) {
          return
        }
        await callRuntimeRpc(target, 'browser.keypress', { ...params, key }, rpcOptions)
        if (
          key === 'Enter' ||
          key === 'Meta+r' ||
          key === 'Meta+Shift+r' ||
          key === 'Control+r' ||
          key === 'Control+Shift+r'
        ) {
          scheduleRemoteTabInfoRefresh(operationToken, 400)
        }
        await readSelectAfterKey({ target, pageId, operationToken }, key)
      } catch (error) {
        if (isCurrentRemoteOperationToken(operationToken)) {
          if (isRemoteBrowserPageMissingError(error)) {
            closeMissingRemotePage(pageId)
            return
          }
          if (isRemoteBrowserInputOpenedDialogError(error)) {
            return
          }
          setPaneNotice({
            kind: 'consequence',
            text: error instanceof Error ? error.message : 'Remote keyboard input failed.'
          })
        }
      }
    })
    return true
  }

  const handleRemoteScreenshotKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (
      remoteBrowserInputMethodOwnsKey(event.nativeEvent) ||
      isEditableKeyboardTarget(event.target)
    ) {
      return
    }
    const platform = getShortcutPlatform()
    // Leave the annotation chord for the window shortcut handler.
    if (
      pickerAvailable &&
      keybindingMatchesAction(
        'browser.annotateElement',
        event.nativeEvent,
        platform,
        useAppStore.getState().keybindings
      )
    ) {
      return
    }
    const clipboardCommand = getNativeClipboardChordCommand(event, platform === 'darwin')
    // Why: forwarding the chord would paste the host's clipboard; the native paste event carries ours.
    if (clipboardCommand === 'paste') {
      return
    }
    const shortcut = getRemoteBrowserKeyboardShortcut(event)
    // Why: forwarding copy or cut would fill the host's clipboard instead of ours.
    if (clipboardCommand && shortcut) {
      const { key, code, keyCode, which, metaKey, ctrlKey, altKey, shiftKey } = event
      // Why keyCode: xterm.js and other web terminals still read it for Ctrl+letter.
      const chord = { key, code, keyCode, which, metaKey, ctrlKey, altKey, shiftKey }
      if (
        enqueueRemoteKeyboardInput({
          method: 'clipboardCommand',
          command: clipboardCommand,
          chord,
          fallbackKey: shortcut
        })
      ) {
        event.preventDefault()
      }
      return
    }
    const key = shortcut ?? getRemoteBrowserKeypressKey(event)
    if (key && enqueueRemoteKeyboardInput({ method: 'browser.keypress', key })) {
      event.preventDefault()
    }
  }

  const handleRemoteScreenshotPaste = (event: React.ClipboardEvent<HTMLElement>): void => {
    const text = getClipboardEventText(event.nativeEvent)
    const copyWriteAtPaste = lastCopyWriteRef.current
    if (
      enqueueRemoteKeyboardInput({ method: 'browser.keyboardInsertText', text, copyWriteAtPaste })
    ) {
      event.preventDefault()
    }
  }

  const handleRemoteTextInput: React.ReactEventHandler<HTMLTextAreaElement> = (event) => {
    if (event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing) {
      return
    }
    const text = event.currentTarget.value
    event.currentTarget.value = ''
    if (text) {
      enqueueRemoteKeyboardInput({ method: 'browser.keyboardInsertText', text })
    }
  }

  const runRemoteEditCommand: RunRemoteBrowserEditCommand = (command, requestId) => {
    if (command === 'copy' || command === 'cut') {
      enqueueRemoteKeyboardInput({ method: 'clipboardCommand', command, chord: null, requestId })
      return
    }
    if (command === 'paste' || command === 'pasteAndMatchStyle') {
      enqueueRemoteKeyboardInput({
        method: 'browser.keyboardInsertText',
        text: null,
        copyWriteAtPaste: lastCopyWriteRef.current,
        requestId
      })
      return
    }
    enqueueRemoteKeyboardInput({ method: 'pageEdit', command, requestId })
  }

  return {
    handleRemoteScreenshotKeyDown,
    handleRemoteScreenshotPaste,
    handleRemoteTextInput,
    sendRemoteKeyboardInput: (input) =>
      enqueueRemoteKeyboardInput(
        'key' in input
          ? { method: 'browser.keypress', key: input.key }
          : { method: 'browser.keyboardInsertText', text: input.text }
      ),
    runRemoteEditCommand
  }
}

function buildRemotePageEditExpression(command: PageEditCommand): string {
  return `(() => {
    let doc = document;
    while (doc.activeElement?.contentDocument) {
      doc = doc.activeElement.contentDocument;
    }
    if (${JSON.stringify(command)} === 'selectAll' && typeof doc.activeElement?.select === 'function') {
      doc.activeElement.select();
    } else {
      doc.execCommand(${JSON.stringify(command)});
    }
  })()`
}
