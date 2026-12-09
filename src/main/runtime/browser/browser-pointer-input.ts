import type { BrowserCommandTargetParams } from './browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'
import { clampOptionalNumber } from './browser-screencast-budget'
import { BrowserError } from '../../browser/browser-error'
import type { BrowserMouseModifier } from '../../../shared/rpc-contract/browser-params'
import type { BrowserContextMenuPress } from '../../../shared/browser-guest-events'

type BrowserPointerButtonParams = BrowserCommandTargetParams & {
  button?: string
  x?: number
  y?: number
  modifiers?: BrowserMouseModifier[]
}

export class RuntimeBrowserPointerInput {
  constructor(
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      'requireAgentBrowserBridge' | 'resolveBrowserCommandTarget'
    >
  ) {}

  async browserKeyboardInsertText(
    params: { text: string } & BrowserCommandTargetParams
  ): Promise<unknown> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .keyboardInsertText(params.text, target.worktreeId, target.browserPageId)
  }

  async browserMouseMove(
    params: { x: number; y: number } & BrowserCommandTargetParams
  ): Promise<unknown> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .mouseMove(params.x, params.y, target.worktreeId, target.browserPageId)
  }

  async browserMouseDown(
    params: BrowserPointerButtonParams & { contextMenuRequest?: BrowserContextMenuPress }
  ): Promise<unknown> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .mouseDown(
        params.button,
        target.worktreeId,
        target.browserPageId,
        params.x,
        params.y,
        params.modifiers,
        params.contextMenuRequest
      )
  }

  async browserMouseClick(
    params: {
      x: number
      y: number
      button?: string
      radius?: number
      modifiers?: BrowserMouseModifier[]
      fileChooserRefusal?: 1
    } & BrowserCommandTargetParams
  ): Promise<unknown> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    try {
      return await this.targets
        .requireAgentBrowserBridge()
        .mouseClick(
          params.x,
          params.y,
          params.button,
          target.worktreeId,
          target.browserPageId,
          clampOptionalNumber(params.radius, 0, 64),
          params.modifiers
        )
    } catch (error) {
      // Older phones replay a rejected tap as another click.
      if (
        params.radius !== undefined &&
        params.fileChooserRefusal !== 1 &&
        error instanceof BrowserError &&
        error.code === 'browser_file_chooser_opened'
      ) {
        return {
          clicked: { x: params.x, y: params.y, button: 'left', adjusted: false, handled: true }
        }
      }
      throw error
    }
  }

  async browserMouseUp(params: BrowserPointerButtonParams): Promise<unknown> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .mouseUp(
        params.button,
        target.worktreeId,
        target.browserPageId,
        params.x,
        params.y,
        params.modifiers
      )
  }

  async browserMouseWheel(
    params: {
      dy: number
      dx?: number
      x?: number
      y?: number
    } & BrowserCommandTargetParams
  ): Promise<unknown> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .mouseWheel(params.dy, params.dx, target.worktreeId, target.browserPageId, params.x, params.y)
  }
}
