import { useCallback, useRef, useState } from 'react'
import * as SelectPrimitive from 'radix-ui/select'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel } from '@/components/ui/select'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import {
  REMOTE_OPEN_SELECT_POPUP_EXPRESSION,
  REMOTE_SELECT_LIST_OPENED_EXPRESSION,
  buildRemoteSelectOptionChoiceExpression,
  groupRemoteSelectPopupOptions,
  readRemoteSelectListOpenedResult,
  readRemoteSelectPopupResult,
  type RemoteSelectListState,
  type RemoteSelectPopup
} from './remote-browser-select-popup-model'
import type {
  RemoteBrowserRuntimeTarget,
  RemoteBrowserPaneNotice
} from './remote-browser-page-input-model'
import type {
  RemoteBrowserOperationToken,
  RemoteBrowserViewportSize
} from './remote-browser-stream-tokens'
import { isRemoteBrowserInputOpenedDialogError } from './remote-browser-stream-errors'

type SelectPress = {
  target: RemoteBrowserRuntimeTarget
  pageId: string
  operationToken: RemoteBrowserOperationToken
}
type Popup = {
  select: RemoteSelectPopup
  press: SelectPress
  anchor: { left: number; top: number; width: number; height: number }
}
const RPC_OPTIONS = { timeoutMs: 3_000, suppressFeatureInteraction: true }
const SELECT_OPENING_KEYS = [
  'Space',
  'Enter',
  'ArrowDown',
  'ArrowUp',
  'Alt+ArrowDown',
  'Alt+ArrowUp'
]
const NON_SELECT_TRUST_MS = 2_000

export function useRemoteBrowserSelectPopup({
  busy,
  imageRef,
  keyboardProxyRef,
  readCssViewport,
  readPageUrl,
  runtimeWorktree,
  isCurrentRemoteOperationToken,
  enqueueRemoteInput,
  scheduleRemoteTabInfoRefresh,
  setPaneNotice
}: {
  busy: boolean
  imageRef: React.RefObject<HTMLImageElement | null>
  keyboardProxyRef: React.RefObject<HTMLTextAreaElement | null>
  readCssViewport: () => RemoteBrowserViewportSize | null
  readPageUrl: () => string | undefined
  runtimeWorktree: string
  isCurrentRemoteOperationToken: (token: RemoteBrowserOperationToken) => boolean
  enqueueRemoteInput: (operation: () => Promise<void>) => Promise<void>
  scheduleRemoteTabInfoRefresh: (token: RemoteBrowserOperationToken, delayMs?: number) => void
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
}) {
  const [popup, setPopup] = useState<Popup | null>(null)
  const requestSequence = useRef(0)
  const recentNonSelect = useRef<{
    operationToken: RemoteBrowserOperationToken
    url: string | undefined
    expiresAt: number
  } | null>(null)
  const pendingPress = useRef<{
    press: SelectPress
    check: Promise<RemoteSelectListState | null>
    sequence: number
  } | null>(null)
  const closeForPageInput = useCallback(() => {
    requestSequence.current++
    setPopup(null)
  }, [])
  const forgetSelectFocus = (): void => {
    recentNonSelect.current = null
  }
  if (popup && busy) {
    setPopup(null)
  }

  const evalOnPage = (press: SelectPress, expression: string): Promise<unknown> =>
    callRuntimeRpc(
      press.target,
      'browser.eval',
      { worktree: runtimeWorktree, page: press.pageId, expression },
      RPC_OPTIONS
    )
  const checkOpen = (press: SelectPress): Promise<RemoteSelectListState | null> =>
    evalOnPage(press, REMOTE_SELECT_LIST_OPENED_EXPRESSION).then(
      readRemoteSelectListOpenedResult,
      () => null
    )
  const checkAfterDown = (press: SelectPress): void => {
    pendingPress.current = { press, check: checkOpen(press), sequence: requestSequence.current }
  }

  const noteFocus = (
    press: SelectPress,
    sequence: number,
    url: string | undefined,
    selectFocused: boolean
  ): void => {
    if (
      sequence === requestSequence.current &&
      url === readPageUrl() &&
      isCurrentRemoteOperationToken(press.operationToken)
    ) {
      recentNonSelect.current = selectFocused
        ? null
        : {
            operationToken: press.operationToken,
            url,
            expiresAt: performance.now() + NON_SELECT_TRUST_MS
          }
    }
  }
  const showOpen = async (press: SelectPress, sequence: number): Promise<void> => {
    if (
      sequence !== requestSequence.current ||
      !isCurrentRemoteOperationToken(press.operationToken)
    ) {
      return
    }
    try {
      const url = readPageUrl()
      const result = readRemoteSelectPopupResult(
        await evalOnPage(press, REMOTE_OPEN_SELECT_POPUP_EXPRESSION)
      )
      if (!result || url !== readPageUrl()) {
        return
      }
      noteFocus(press, sequence, url, result.selectFocused)
      const model = result.popup
      const image = imageRef.current
      const css = readCssViewport()
      if (
        !model ||
        !image ||
        !css ||
        sequence !== requestSequence.current ||
        !isCurrentRemoteOperationToken(press.operationToken)
      ) {
        return
      }
      const frame = image.getBoundingClientRect()
      const sx = frame.width / css.width
      const sy = frame.height / css.height
      const { rect } = model
      setPopup({
        select: model,
        press,
        anchor: {
          left: frame.left + rect.x * sx,
          top: frame.top + rect.y * sy,
          width: rect.width * sx,
          height: rect.height * sy
        }
      })
    } catch {
      // A probe isn't user input; the press already landed.
    }
  }

  const readAfterUp = async (token: RemoteBrowserOperationToken): Promise<void> => {
    const pending = pendingPress.current
    pendingPress.current = null
    if (!pending || pending.press.operationToken !== token) {
      return
    }
    const { press, check, sequence } = pending
    if ((await check)?.open) {
      await showOpen(press, sequence)
    } else {
      const url = readPageUrl()
      void checkOpen(press).then((afterClick) => {
        if (afterClick) {
          noteFocus(press, sequence, url, afterClick.selectFocused)
        }
        if (afterClick?.open && sequence === requestSequence.current && url === readPageUrl()) {
          void enqueueRemoteInput(() => showOpen(press, sequence))
        }
      })
    }
  }

  const readAfterKey = async (press: SelectPress, key: string): Promise<void> => {
    const base = key.replace('Shift+', '')
    if (base === 'Tab' || base === 'Escape') {
      forgetSelectFocus()
      return
    }
    if (!SELECT_OPENING_KEYS.includes(base)) {
      return
    }
    const known = recentNonSelect.current
    if (
      known &&
      known.expiresAt > performance.now() &&
      isCurrentRemoteOperationToken(known.operationToken) &&
      known.url === readPageUrl()
    ) {
      return
    }
    await showOpen(press, requestSequence.current)
  }

  const choose = (current: Popup, index: number): void => {
    setPopup(null)
    const option = current.select.options[index]
    if (!option || option.disabled || option.hidden) {
      return
    }
    const { press } = current
    void enqueueRemoteInput(async () => {
      if (!isCurrentRemoteOperationToken(press.operationToken)) {
        return
      }
      try {
        await evalOnPage(
          press,
          buildRemoteSelectOptionChoiceExpression({
            index,
            label: option.label,
            optionCount: current.select.optionCount
          })
        )
        scheduleRemoteTabInfoRefresh(press.operationToken, 250)
      } catch (error) {
        if (
          isCurrentRemoteOperationToken(press.operationToken) &&
          !isRemoteBrowserInputOpenedDialogError(error)
        ) {
          setPaneNotice({
            kind: 'consequence',
            text: error instanceof Error ? error.message : 'Choosing the option failed.'
          })
        }
      }
    })
  }

  const element =
    popup && !busy ? (
      <Select
        open
        value={popup.select.selectedIndex < 0 ? undefined : String(popup.select.selectedIndex)}
        onValueChange={(value) => choose(popup, Number(value))}
        onOpenChange={(open) => {
          if (!open) {
            setPopup(null)
          }
        }}
      >
        <SelectPrimitive.Trigger
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none fixed opacity-0"
          style={popup.anchor}
        />
        <SelectContent
          data-testid="remote-browser-select-popup"
          position="popper"
          side="bottom"
          align="start"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            keyboardProxyRef.current?.focus({ preventScroll: true })
          }}
          onKeyDown={(event) => {
            if (event.key === 'Tab') {
              event.preventDefault()
              setPopup(null)
            }
          }}
        >
          {groupRemoteSelectPopupOptions(popup.select.options).map((group) => (
            <SelectGroup key={group.options[0]?.index}>
              {group.label !== null ? <SelectLabel>{group.label}</SelectLabel> : null}
              {group.options.map((option) => (
                <SelectItem
                  key={option.index}
                  value={String(option.index)}
                  disabled={option.disabled}
                >
                  {option.label || '\u00a0'}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    ) : null
  return {
    checkAfterDown,
    readAfterUp,
    readAfterKey,
    closeForPageInput,
    forgetSelectFocus,
    element
  }
}
