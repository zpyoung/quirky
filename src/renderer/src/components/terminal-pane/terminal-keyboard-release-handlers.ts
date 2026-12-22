import type { KeyboardHandlersDeps } from './terminal-keyboard-dependencies'
import type { createTerminalKeyboardRuntime } from './terminal-keyboard-runtime'

type Runtime = ReturnType<typeof createTerminalKeyboardRuntime>
type ReleaseContext = KeyboardHandlersDeps &
  Pick<
    Runtime,
    | 'optionKeyLocations'
    | 'optionKittyReleases'
    | 'deferredNewlineSender'
    | 'deferredChordSender'
    | 'nativeOnlyShortcutTracker'
  >

export function createTerminalKeyboardReleaseHandlers(context: ReleaseContext) {
  const {
    optionKeyLocations,
    optionKittyReleases,
    deferredNewlineSender,
    deferredChordSender,
    nativeOnlyShortcutTracker
  } = context

  const onKeyUp = (e: KeyboardEvent): void => {
    optionKeyLocations.keyUp(e)
    if (optionKittyReleases.settle(e)) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    if (e.key === 'Enter') {
      deferredNewlineSender.releaseRedispatchedEnter(e)
    }
  }

  const onNativeOnlyShortcutCompanion = (e: KeyboardEvent): void => {
    if (nativeOnlyShortcutTracker.consumeCompanion(e)) {
      if (e.type === 'keypress') {
        e.preventDefault()
      }
      e.stopImmediatePropagation()
    }
  }

  const onNativeOnlyBeforeInput = (e: Event): void => {
    if (!(e instanceof InputEvent) || !nativeOnlyShortcutTracker.shouldSuppressBeforeInput(e)) {
      return
    }
    e.preventDefault()
    e.stopImmediatePropagation()
  }

  const onNativeOnlyBlur = (): void => {
    optionKeyLocations.clear()
    optionKittyReleases.clear()
    nativeOnlyShortcutTracker.clear()
    deferredNewlineSender.clearRedispatchedEnters()
    deferredChordSender.cancelPending()
  }

  return { onKeyUp, onNativeOnlyShortcutCompanion, onNativeOnlyBeforeInput, onNativeOnlyBlur }
}
