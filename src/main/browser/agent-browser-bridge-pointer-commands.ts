import type {
  BrowserMouseModifier,
  ResolvedBrowserCommandTarget
} from './agent-browser-bridge-types'
import { BrowserError } from './cdp-bridge'
import { cdpMouseModifierMask, normalizeCdpPointerButton } from './agent-browser-bridge-mouse'
import {
  assertFinitePointerValues,
  cdpPointerStateFor,
  pressCdpPointerButton,
  releaseCdpPointerButton,
  resolveCdpPointerReleaseButton,
  type CdpPointerState
} from './cdp-pointer-input'
import { acquireElectronDebugger } from './electron-debugger-lease'
import { assertExpectedPageUrlForStep } from './browser-expected-page-url'
import { sendGuestCdpCommand } from './guest-cdp-command'
import { AgentBrowserBridgeInputCommands } from './agent-browser-bridge-input-commands'
import { isEmbeddedGuest } from './guest-direct-key-input'
import { enablePageFocusEmulation } from './agent-input-focus-guard'
import { waitForGuestFirstPaint } from './guest-first-paint'
import { getActiveRpcCaller } from '../runtime/rpc/rpc-active-caller'
import { isAgentRpcCaller } from '../runtime/rpc/rpc-caller-identity'
import type { BrowserContextMenuPress } from '../../shared/browser-guest-events'
import {
  forgetGuestContextMenus,
  noteInjectedRightPress
} from './browser-guest-context-menu-target'

type CdpPointerEventParams = {
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased' | 'mouseWheel'
  x: number
  y: number
  button?: string
  buttons?: number
  clickCount?: number
  modifiers?: number
  deltaX?: number
  deltaY?: number
}

/**
 * Coordinate pointer input (move/down/up/wheel), dispatched over the Electron debugger.
 *
 * Element-ref interactions stay on the agent-browser helper because they need its
 * accessibility snapshot; these four carry their own coordinates and need nothing from it.
 */
export abstract class AgentBrowserBridgePointerCommands extends AgentBrowserBridgeInputCommands {
  // Why: coordinate pointer input needs no accessibility snapshot, so it dispatches over
  // the debugger `mouseClick` already uses instead of spawning a helper per event.
  private async dispatchPointerEvent<T>(
    sessionName: string,
    target: ResolvedBrowserCommandTarget,
    describe: string,
    build: (state: CdpPointerState) => {
      params: CdpPointerEventParams
      preMove?: CdpPointerEventParams
      press?: boolean
      contextMenuRequest?: BrowserContextMenuPress
      result: T
    }
  ): Promise<T> {
    const wc = this.getWebContents(target.webContentsId)
    if (!wc || wc.isDestroyed()) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${target.browserPageId} is no longer available`
      )
    }
    const caller = getActiveRpcCaller()
    const state = cdpPointerStateFor(wc, !caller || isAgentRpcCaller(caller) ? 'agent' : 'viewer')
    // Why: build() mutates the tracked state before the event is on the wire; a rejected
    // dispatch changed nothing in the page, so the pre-dispatch state is what is real —
    // keeping the mutation would leave a phantom held button on every later event.
    const preDispatch = { ...state }
    let releaseDebugger = (): void => {}
    let releaseFocusGuard = (): void => {}
    try {
      releaseDebugger = acquireElectronDebugger(wc).release
      const { params, preMove, press, contextMenuRequest, result } = build(state)
      await this.waitForPagePaint(wc, target.webContentsId)
      await this.browserManager.showAgentPointer(wc, params)
      if (press) {
        releaseFocusGuard = await this.focusPageForPress(wc, target.webContentsId)
      }
      assertExpectedPageUrlForStep()
      if (preMove) {
        await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', preMove)
        preDispatch.x = preMove.x
        preDispatch.y = preMove.y
        assertExpectedPageUrlForStep()
      }
      if (params.type === 'mousePressed' && params.button !== 'right') {
        forgetGuestContextMenus(wc)
      }
      const cancelMenuPress =
        params.type === 'mousePressed' && params.button === 'right'
          ? noteInjectedRightPress(wc, contextMenuRequest)
          : undefined
      try {
        await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', params)
      } catch (error) {
        cancelMenuPress?.()
        throw error
      }
      return result
    } catch (error) {
      Object.assign(state, preDispatch)
      // Why: attach/dispatch reject with plain Errors, which the RPC layer would report as
      // runtime_error — the helper path this replaced always produced a browser_* code, and
      // the pane only reclaims a dead page when it sees one.
      if (error instanceof BrowserError) {
        throw error
      }
      if (!this.getWebContents(target.webContentsId)) {
        throw this.createPageUnavailableError(sessionName)
      }
      throw new BrowserError(
        'browser_error',
        `Failed to ${describe} in browser page ${target.browserPageId}: ${error instanceof Error ? error.message : String(error)}`
      )
    } finally {
      releaseFocusGuard()
      releaseDebugger()
    }
  }

  // Bridge input skips the CDP proxy's queue, so it waits for the first paint itself.
  protected async waitForPagePaint(wc: Electron.WebContents, webContentsId: number): Promise<void> {
    await waitForGuestFirstPaint(
      wc,
      (method, params, sessionId) => sendGuestCdpCommand(wc, method, params, sessionId),
      () => this.browserManager.holdPaintForCapture(webContentsId)
    )
  }

  // Focus emulation keeps popup and offscreen input from raising their native windows.
  protected async focusPageForPress(
    wc: Electron.WebContents,
    webContentsId: number
  ): Promise<() => void> {
    await enablePageFocusEmulation((method, params) => sendGuestCdpCommand(wc, method, params), wc)
    if (!isEmbeddedGuest(wc)) {
      return () => {}
    }
    return await this.browserManager.guardUserFocusForAgentInput(webContentsId)
  }

  async mouseMove(
    x: number,
    y: number,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueInertAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) =>
        this.dispatchPointerEvent(sessionName, target, 'move the pointer', (state) => {
          assertFinitePointerValues({ x, y })
          state.x = x
          state.y = y
          return {
            params: {
              type: 'mouseMoved',
              x,
              y,
              button: state.button,
              buttons: state.buttons
            },
            result: { moved: true }
          }
        }),
      { ensureSession: false }
    )
  }

  async mouseDown(
    button?: string,
    worktreeId?: string,
    browserPageId?: string,
    x?: number,
    y?: number,
    modifiers?: BrowserMouseModifier[],
    contextMenuRequest?: BrowserContextMenuPress
  ): Promise<unknown> {
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) =>
        this.dispatchPointerEvent(sessionName, target, 'press the pointer', (state) => {
          const cdpButton = normalizeCdpPointerButton(button)
          const menuPress = cdpButton === 'right' ? contextMenuRequest : undefined
          const preMove = positionPointer(state, menuPress?.x ?? x, menuPress?.y ?? y)
          pressCdpPointerButton(state, cdpButton)
          return {
            preMove,
            press: true,
            contextMenuRequest: menuPress,
            params: {
              type: 'mousePressed',
              x: state.x,
              y: state.y,
              button: cdpButton,
              buttons: state.buttons,
              ...(modifiers ? { modifiers: cdpMouseModifierMask(modifiers) } : {}),
              clickCount: state.clickCount
            },
            result: {
              pressed: true,
              ...(x !== undefined && y !== undefined ? { positioned: true } : {})
            }
          }
        }),
      { ensureSession: false }
    )
  }

  async mouseUp(
    button?: string,
    worktreeId?: string,
    browserPageId?: string,
    x?: number,
    y?: number,
    modifiers?: BrowserMouseModifier[]
  ): Promise<unknown> {
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) =>
        this.dispatchPointerEvent(sessionName, target, 'release the pointer', (state) => {
          const preMove = positionPointer(state, x, y)
          const cdpButton = normalizeCdpPointerButton(
            button ?? resolveCdpPointerReleaseButton(state)
          )
          releaseCdpPointerButton(state, cdpButton)
          return {
            preMove,
            params: {
              type: 'mouseReleased',
              x: state.x,
              y: state.y,
              button: cdpButton,
              buttons: state.buttons,
              ...(modifiers ? { modifiers: cdpMouseModifierMask(modifiers) } : {}),
              clickCount: state.clickCount
            },
            result: {
              released: true,
              ...(x !== undefined && y !== undefined ? { positioned: true } : {})
            }
          }
        }),
      { ensureSession: false }
    )
  }

  async mouseWheel(
    dy: number,
    dx?: number,
    worktreeId?: string,
    browserPageId?: string,
    x?: number,
    y?: number
  ): Promise<unknown> {
    return this.enqueueInertAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) =>
        this.dispatchPointerEvent(sessionName, target, 'scroll', (state) => {
          assertFinitePointerValues({ dy, ...(dx == null ? {} : { dx }) })
          const preMove = positionPointer(state, x, y)
          const deltaX = dx ?? 0
          return {
            preMove,
            // Why: dispatch at the tracked position so the scrollable under the cursor
            // scrolls; the helper always dispatched wheel at (0,0).
            params: {
              type: 'mouseWheel',
              x: state.x,
              y: state.y,
              deltaX,
              deltaY: dy,
              buttons: state.buttons
            },
            result: { scrolled: true, deltaX, deltaY: dy }
          }
        }),
      { ensureSession: false }
    )
  }
}

function positionPointer(
  state: CdpPointerState,
  x?: number,
  y?: number
): CdpPointerEventParams | undefined {
  if (x === undefined && y === undefined) {
    return
  }
  if (x === undefined || y === undefined) {
    throw new BrowserError('invalid_argument', 'Mouse position requires both x and y coordinates')
  }
  assertFinitePointerValues({ x, y })
  if (state.x === x && state.y === y) {
    return
  }
  state.x = x
  state.y = y
  return { type: 'mouseMoved', x, y, button: state.button, buttons: state.buttons }
}
