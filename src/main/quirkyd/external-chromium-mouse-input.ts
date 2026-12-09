import { isRecord } from '../../shared/agent-status-child-work-value-guards'
import { BrowserError } from '../browser/browser-error'
import type { CdpCommandSender } from '../browser/snapshot-engine'
import {
  assertFinitePointerValues,
  cancelCdpPointerPress,
  pressCdpPointerButton,
  releaseCdpPointerButton,
  resolveCdpPointerReleaseButton,
  type CdpPointerState
} from '../browser/cdp-pointer-input'
import {
  cdpPointerButtonMask,
  normalizeCdpMouseButton,
  normalizeCdpPointerButton
} from '../browser/agent-browser-bridge-mouse'
import {
  extractBatchSteps,
  parseBatchStepTokens,
  resolveBatchOutcomeTokens
} from '../browser/agent-browser-passthrough-frame-scope'
export type ExternalChromiumCdpContext = {
  withPageCdp: <T>(run: (send: CdpCommandSender) => Promise<T>) => Promise<T>
  verifyExpectedUrl?: () => Promise<void>
  pointer?: CdpPointerState
  childFrameScoped?: boolean
}

const POINTER_METHODS: Record<string, true> = {
  browserMouseClick: true,
  browserMouseDown: true,
  browserMouseMove: true,
  browserMouseUp: true,
  browserMouseWheel: true
}

export async function runExternalChromiumMouseInput(
  method: string,
  params: Record<string, unknown>,
  context?: ExternalChromiumCdpContext
): Promise<unknown> {
  if (!Object.hasOwn(POINTER_METHODS, method)) {
    return null
  }
  const state = context?.pointer
  if (!context || !state) {
    throw new BrowserError(
      'browser_command_unavailable',
      'The Chromium DevTools connection is unavailable.'
    )
  }
  if (params.radius != null || (Array.isArray(params.modifiers) && params.modifiers.length > 0)) {
    throw new BrowserError(
      'browser_command_unavailable',
      `${method} with radius or modifiers is not supported by this browser provider.`
    )
  }
  const { x, y } = params
  const positioned = x !== undefined || y !== undefined
  if (
    (positioned || method === 'browserMouseClick' || method === 'browserMouseMove') &&
    (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y))
  ) {
    throw new BrowserError('invalid_argument', 'Pointer input requires finite x and y coordinates.')
  }
  const point = { x: typeof x === 'number' ? x : state.x, y: typeof y === 'number' ? y : state.y }
  const buttonText = typeof params.button === 'string' ? params.button : undefined
  if (method === 'browserMouseClick') {
    const button = normalizeCdpMouseButton(buttonText)
    if ((state.buttons & cdpPointerButtonMask(button)) !== 0) {
      throw new BrowserError(
        'invalid_argument',
        `Mouse button ${button} is already pressed; release it before clicking.`
      )
    }
  }
  return context.withPageCdp(async (send) => {
    const dispatch = async (
      type: string,
      fields: Record<string, unknown> = {}
    ): Promise<unknown> => {
      await context.verifyExpectedUrl?.()
      return send('Input.dispatchMouseEvent', { type, ...point, buttons: state.buttons, ...fields })
    }
    if (positioned) {
      await dispatch('mouseMoved', { button: state.button })
      Object.assign(state, point)
    }
    switch (method) {
      case 'browserMouseMove':
        return { moved: true }
      case 'browserMouseWheel': {
        const dy = Number(params.dy)
        const dx = Number(params.dx ?? 0)
        assertFinitePointerValues({ dy, dx })
        await dispatch('mouseWheel', { deltaX: dx, deltaY: dy })
        return { scrolled: true, deltaX: dx, deltaY: dy }
      }
      case 'browserMouseDown':
      case 'browserMouseUp': {
        const press = method === 'browserMouseDown'
        const next = { ...state }
        const button = normalizeCdpPointerButton(
          buttonText ?? (press ? undefined : resolveCdpPointerReleaseButton(state))
        )
        if (press) {
          pressCdpPointerButton(next, button)
        } else {
          releaseCdpPointerButton(next, button)
        }
        await dispatch(press ? 'mousePressed' : 'mouseReleased', {
          button,
          buttons: next.buttons,
          clickCount: next.clickCount
        })
        Object.assign(state, next)
        return press ? { pressed: true } : { released: true }
      }
      case 'browserMouseClick': {
        const button = normalizeCdpMouseButton(buttonText)
        await dispatch('mousePressed', {
          button,
          buttons: state.buttons | cdpPointerButtonMask(button),
          clickCount: 1
        })
        try {
          await dispatch('mouseReleased', { button, clickCount: 1 })
        } catch (error) {
          await cancelCdpPointerPress(send, state.buttons).catch(() => {})
          throw error
        }
        return { clicked: { ...point, button, adjusted: false, handled: false } }
      }
      default:
        return null
    }
  })
}

export function updatePointerFromPassthroughExec(
  pointer: CdpPointerState,
  command: readonly string[],
  result?: unknown
): void {
  const applyTokens = (tokens: readonly string[]): void => {
    if (tokens[0] !== 'mouse') {
      return
    }
    switch (tokens[1]) {
      case 'move':
      case 'click': {
        const x = Number(tokens[2])
        const y = Number(tokens[3])
        if (Number.isFinite(x) && Number.isFinite(y)) {
          Object.assign(pointer, { x, y })
        }
        return
      }
      case 'down':
        pressCdpPointerButton(pointer, normalizeCdpPointerButton(tokens[2]))
        return
      case 'up':
        releaseCdpPointerButton(pointer, normalizeCdpPointerButton(tokens[2]))
        return
      default:
        return
    }
  }
  if (command[0] === 'mouse') {
    applyTokens(command)
    return
  }
  if (command[0] !== 'batch') {
    return
  }
  const { rawSteps, nonEmptySteps } = extractBatchSteps(command)
  const outcomes = Array.isArray(result) ? result : undefined
  if (outcomes) {
    for (let i = 0; i < outcomes.length; i += 1) {
      const outcome = outcomes[i]
      if (!isRecord(outcome) || outcome.success !== true) {
        continue
      }
      applyTokens(resolveBatchOutcomeTokens(outcome, i, rawSteps, nonEmptySteps))
    }
    return
  }
  for (const step of nonEmptySteps) {
    applyTokens(parseBatchStepTokens(step))
  }
}
