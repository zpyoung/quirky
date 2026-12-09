import type { BrowserMouseModifier } from './agent-browser-bridge-types'
import { BrowserError } from './cdp-bridge'
import {
  normalizeCdpMouseButton,
  cdpPointerButtonMask,
  cdpMouseModifierMask,
  resolveMobileTouchClickPoint
} from './agent-browser-bridge-mouse'
import { acquireElectronDebugger } from './electron-debugger-lease'
import { assertExpectedPageUrlForStep } from './browser-expected-page-url'
import {
  assertFinitePointerValues,
  cancelCdpPointerPress,
  cdpPointerStateFor
} from './cdp-pointer-input'
import { forgetRemoteCliHeldMousePress } from './remote-cli-page-admission'
import { sendGuestCdpCommand } from './guest-cdp-command'
import { touchEmulationParams } from './guest-touch-emulation'
import { assertRemoteCliBrowserAccess } from '../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { AgentBrowserBridgePointerCommands } from './agent-browser-bridge-pointer-commands'
import { agentBrowserSetMediaArguments } from './agent-browser-set-media-arguments'
import { forgetBrowserGuestInputGestures } from './browser-guest-input-gesture'
import { creditBrowserViewerInput } from './browser-page-input-credit'
import { resolveBrowserRouteGuestPopupOpener } from './browser-route-guest-popup-ownership'
import { getActiveRpcCaller } from '../runtime/rpc/rpc-active-caller'
import { isAgentRpcCaller } from '../runtime/rpc/rpc-caller-identity'
import {
  forgetGuestContextMenus,
  noteInjectedRightPress
} from './browser-guest-context-menu-target'

export abstract class AgentBrowserBridgeMouseCommands extends AgentBrowserBridgePointerCommands {
  // ── Mouse commands ──

  async mouseClick(
    x: number,
    y: number,
    button?: string,
    worktreeId?: string,
    browserPageId?: string,
    radius?: number,
    modifiers?: BrowserMouseModifier[]
  ): Promise<unknown> {
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        const wc = this.getWebContents(target.webContentsId)
        if (!wc || wc.isDestroyed()) {
          throw new BrowserError(
            'browser_tab_not_found',
            `Browser page ${target.browserPageId} is no longer available`
          )
        }
        assertFinitePointerValues({ x, y })
        const caller = getActiveRpcCaller()
        const state = cdpPointerStateFor(
          wc,
          !caller || isAgentRpcCaller(caller) ? 'agent' : 'viewer'
        )
        const cdpButton = normalizeCdpMouseButton(button)
        const buttons = cdpPointerButtonMask(cdpButton)
        const heldButtons = state.buttons
        if ((heldButtons & buttons) !== 0) {
          throw new BrowserError(
            'invalid_argument',
            `Mouse button ${cdpButton} is already pressed; release it before clicking.`
          )
        }
        const cdpModifiers = cdpMouseModifierMask(modifiers)
        const lease = acquireElectronDebugger(wc)
        let releaseFocusGuard = (): void => {}
        try {
          await this.waitForPagePaint(wc, target.webContentsId)
          await this.browserManager.showAgentPointer(wc, { type: 'mouseMoved', x, y })
          releaseFocusGuard = await this.focusPageForPress(wc, target.webContentsId)
          // Why: the hit test below can activate the element, and access may be revoked meanwhile.
          assertRemoteCliBrowserAccess(target.webContentsId)
          assertExpectedPageUrlForStep()
          forgetBrowserGuestInputGestures(wc)
          if (cdpButton !== 'right') {
            forgetGuestContextMenus(wc)
          }
          if (creditBrowserViewerInput(wc)) {
            this.browserManager.releaseAgentLead(
              resolveBrowserRouteGuestPopupOpener(wc.id) ?? wc.id
            )
          }
          const point =
            cdpButton === 'left'
              ? // Why: DOM activation can't carry Cmd/Ctrl/Alt/Shift, so modifier clicks use the adjusted point and let CDP dispatch the event.
                await resolveMobileTouchClickPoint(
                  wc.debugger,
                  x,
                  y,
                  radius,
                  cdpModifiers === 0 && heldButtons === 0
                )
              : { x, y, adjusted: false, handled: false }
          // Why: land the tap as one atomic op — separate move/down/up CLI calls visibly hover and can miss small controls.
          // Why: mobile-emulated BrowserViews can ignore CDP mouse clicks, so the runtime may already have activated DOM controls.
          await this.browserManager.showAgentPointer(wc, {
            type: 'mousePressed',
            x: point.x,
            y: point.y
          })
          if (!point.handled) {
            assertExpectedPageUrlForStep()
            await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: point.x,
              y: point.y,
              button: state.button,
              buttons: heldButtons,
              modifiers: cdpModifiers
            })
            assertExpectedPageUrlForStep()
            state.x = point.x
            state.y = point.y
            const cancelMenuPress = cdpButton === 'right' ? noteInjectedRightPress(wc) : undefined
            try {
              await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', {
                type: 'mousePressed',
                x: point.x,
                y: point.y,
                button: cdpButton,
                buttons: heldButtons | buttons,
                modifiers: cdpModifiers,
                clickCount: 1
              })
            } catch (error) {
              cancelMenuPress?.()
              throw error
            }
            try {
              assertExpectedPageUrlForStep()
              await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x: point.x,
                y: point.y,
                button: cdpButton,
                buttons: heldButtons,
                modifiers: cdpModifiers,
                clickCount: 1
              })
            } catch (error) {
              cancelMenuPress?.()
              await cancelCdpPointerPress(
                (method, params) => sendGuestCdpCommand(wc, method, params),
                heldButtons
              )
                .then(() => forgetRemoteCliHeldMousePress(wc.id, cdpButton))
                .catch(() => {})
              throw error
            }
          }
          state.x = point.x
          state.y = point.y
          return {
            clicked: {
              x: point.x,
              y: point.y,
              button: cdpButton,
              adjusted: point.adjusted,
              handled: point.handled
            }
          }
        } finally {
          releaseFocusGuard()
          lease.release()
        }
      },
      { ensureSession: false }
    )
  }

  // ── Find (semantic locators) ──

  async find(
    locator: string,
    value: string,
    action: string,
    text?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    const run = async (sessionName: string): Promise<unknown> => {
      const args = ['find', locator, value, action]
      if (text) {
        args.push(text)
      }
      return await this.execAgentBrowser(sessionName, args)
    }
    // `text` reads the element; every other find action acts on it.
    return action === 'text'
      ? this.enqueueTargetedCommand(worktreeId, browserPageId, run)
      : this.enqueuePageAction(worktreeId, browserPageId, run)
  }

  // ── Set commands ──

  async setDevice(name: string, worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName, target) => {
      const result = await this.execAgentBrowser(sessionName, ['set', 'device', name])
      const wc = this.requireTargetWebContents(target)
      // agent-browser sets only metrics and user agent; without touch the page still reports pointer: fine.
      const mobile =
        typeof result === 'object' &&
        result !== null &&
        'mobile' in result &&
        result.mobile === true
      await sendGuestCdpCommand(
        wc,
        'Emulation.setTouchEmulationEnabled',
        touchEmulationParams(mobile)
      )
      return result
    })
  }

  async setOffline(state?: string, worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const args = ['set', 'offline']
      if (state) {
        args.push(state)
      }
      return await this.execAgentBrowser(sessionName, args)
    })
  }

  async setHeaders(
    headersJson: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['set', 'headers', headersJson])
    })
  }

  async setCredentials(
    user: string,
    pass: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['set', 'credentials', user, pass])
    })
  }

  async setMedia(
    colorScheme?: string,
    reducedMotion?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    const args = agentBrowserSetMediaArguments(colorScheme, reducedMotion)
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, args)
    })
  }
}
