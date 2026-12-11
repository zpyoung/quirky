import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FocusEvent,
  type KeyboardEvent
} from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { ServeSimKeyboardFrame } from '../../../../shared/emulator-keyboard-frame'
import type { ScrcpyKeyboardInput } from '../../../../shared/emulator-scrcpy-keyboard'
import { androidKeyboardInput } from './android-keyboard-input'
import { KEYBOARD_FRAME_DELAY_MS } from './use-emulator-control-stream'
import { pasteTextIntoEmulator, type EmulatorKeyboardPasteResult } from './emulator-keyboard-paste'
import {
  HeldSimulatorInput,
  simulatorKeyFrames,
  type HeldSimulatorInputSinks,
  type SimulatorKeyPress
} from './simulator-keyboard-input'
import { useEmulatorKeyboardProxy } from './use-emulator-keyboard-proxy'

type UseEmulatorScreenKeyboardArgs = {
  cancelKeyboardFrames: () => void
  canInteract: boolean
  sendAndroidKeyboard?: (input: ScrcpyKeyboardInput | null) => Promise<boolean>
  sendKeyboardFrames: (frames: ServeSimKeyboardFrame[]) => boolean
  worktreeId: string
}

export function useEmulatorScreenKeyboard({
  cancelKeyboardFrames,
  canInteract,
  sendAndroidKeyboard,
  sendKeyboardFrames,
  worktreeId
}: UseEmulatorScreenKeyboardArgs) {
  const captureActiveRef = useRef(false)
  const pasteRequestIdRef = useRef(0)
  // True once main has put the simulator's hardware layout on the Mac's, so physical keys type what the Mac key shows.
  const physicalKeysRef = useRef(false)
  const layoutSyncIdRef = useRef(0)
  const [keyboardCaptureActive, setKeyboardCaptureActive] = useState(false)

  // Keys wait during a layout sync (so none goes under the old layout) and behind committed IME text.
  const [heldInput] = useState(() => new HeldSimulatorInput())
  const simulatorSinks = useMemo<HeldSimulatorInputSinks>(
    () => ({
      keyFrames: (press) => simulatorKeyFrames(press, physicalKeysRef.current),
      sendFrames: (frames) =>
        captureActiveRef.current && sendKeyboardFrames(frames)
          ? (frames.length - 1) * KEYBOARD_FRAME_DELAY_MS
          : null,
      typeText: (text) =>
        callRuntimeRpc({ kind: 'local' }, 'emulator.type', { text, worktree: worktreeId })
    }),
    [sendKeyboardFrames, worktreeId]
  )
  const onCommitText = useCallback(
    (text: string) => {
      if (sendAndroidKeyboard) {
        void sendAndroidKeyboard({ kind: 'text', text })
      } else {
        heldInput.commitText(text, simulatorSinks)
      }
    },
    [heldInput, sendAndroidKeyboard, simulatorSinks]
  )
  const { physicalDeadKeyRef, keyboardProxyRef, ...keyboardProxyHandlers } =
    useEmulatorKeyboardProxy({
      canInteract,
      captureActiveRef,
      onCommitText
    })

  const syncKeyboardLayout = useCallback((): void => {
    const syncId = ++layoutSyncIdRef.current
    heldInput.startSync()
    // A dead key the simulator took under the old layout no longer owns the Mac's next composition.
    physicalDeadKeyRef.current = false
    void callRuntimeRpc<{ physicalKeys: boolean }>(
      { kind: 'local' },
      'emulator.syncKeyboardLayout',
      { worktree: worktreeId }
    )
      .then((result) => result.physicalKeys === true)
      .catch(() => false)
      .then((physicalKeys) => {
        if (syncId !== layoutSyncIdRef.current) {
          return
        }
        physicalKeysRef.current = physicalKeys
        heldInput.finishSync(simulatorSinks)
      })
  }, [heldInput, physicalDeadKeyRef, simulatorSinks, worktreeId])

  const cancelActivePaste = useCallback((): void => {
    pasteRequestIdRef.current += 1
    cancelKeyboardFrames()
  }, [cancelKeyboardFrames])

  const setCaptureActive = useCallback(
    (active: boolean): void => {
      if (!active) {
        cancelActivePaste()
        if (captureActiveRef.current) {
          void sendAndroidKeyboard?.(null)
        }
        // Keys buffered for this capture must not be delivered into a later one.
        layoutSyncIdRef.current += 1
        heldInput.clear()
        physicalDeadKeyRef.current = false
      } else if (!captureActiveRef.current && !sendAndroidKeyboard) {
        syncKeyboardLayout()
      }
      captureActiveRef.current = active
      setKeyboardCaptureActive(active)
    },
    [cancelActivePaste, heldInput, physicalDeadKeyRef, sendAndroidKeyboard, syncKeyboardLayout]
  )

  // A Mac input source switch while typing into the simulator moves its layout too.
  useEffect(
    () =>
      sendAndroidKeyboard
        ? undefined
        : window.api.app.onKeyboardLayoutChanged((event) => {
            if (event.phase === 'invalidated' && captureActiveRef.current) {
              syncKeyboardLayout()
            }
          }),
    [sendAndroidKeyboard, syncKeyboardLayout]
  )

  useEffect(() => {
    if (!canInteract) {
      setCaptureActive(false)
    }
  }, [canInteract, setCaptureActive])

  // Input still held when the pane closes must not reach the device afterwards.
  useEffect(() => () => heldInput.clear(), [heldInput])

  const enableKeyboardCapture = useCallback(() => {
    if (canInteract) {
      try {
        keyboardProxyRef.current?.focus({ preventScroll: true })
      } catch {}
      setCaptureActive(true)
    }
  }, [canInteract, keyboardProxyRef, setCaptureActive])

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      // Focus moving between the screen and its keyboard proxy stays in the pane.
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      ) {
        return
      }
      setCaptureActive(false)
    },
    [setCaptureActive]
  )

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const simulatorOption = !sendAndroidKeyboard && (physicalKeysRef.current || heldInput.holding)
      // A key the host input method is composing with is the IME's; its text arrives on commit.
      const imeKey = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
      // Only a simulator known to follow the Mac layout composes dead keys from physical keys.
      const simulatorDeadKey =
        !sendAndroidKeyboard &&
        physicalKeysRef.current &&
        !heldInput.syncingLayout &&
        (event.key === 'Dead' || (imeKey && physicalDeadKeyRef.current))
      if (event.key === 'Dead' && !simulatorDeadKey) {
        // The Mac composes this dead key, so its composition must reach the device.
        physicalDeadKeyRef.current = false
      }
      if (
        !canInteract ||
        ((imeKey || event.key === 'Dead') && !simulatorDeadKey) ||
        event.metaKey ||
        event.ctrlKey ||
        (event.altKey && !simulatorOption)
      ) {
        return
      }

      if (event.key === 'Escape') {
        if (captureActiveRef.current) {
          setCaptureActive(false)
          keyboardProxyRef.current?.blur()
          event.currentTarget.blur()
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }

      if (!captureActiveRef.current) {
        if (event.key === 'Enter' || event.key === ' ') {
          setCaptureActive(true)
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }

      const press: SimulatorKeyPress = {
        alt: event.altKey,
        capsLetter:
          event.getModifierState('CapsLock') &&
          [...event.key].length === 1 &&
          event.key !== event.key.toLowerCase(),
        code: event.code,
        key: event.key,
        shift: event.shiftKey
      }
      if (sendAndroidKeyboard) {
        const input = androidKeyboardInput(press)
        if (!input) {
          return
        }
        void sendAndroidKeyboard(input)
      } else {
        // A key the simulator can't press is left to the proxy, which commits its text.
        if (heldInput.pressKey(press, simulatorSinks) === 'unsupported') {
          return
        }
        if (event.key === 'Dead' || !imeKey) {
          physicalDeadKeyRef.current = event.key === 'Dead'
        }
      }
      event.preventDefault()
      event.stopPropagation()
    },
    [
      canInteract,
      heldInput,
      keyboardProxyRef,
      physicalDeadKeyRef,
      sendAndroidKeyboard,
      setCaptureActive,
      simulatorSinks
    ]
  )

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      if (!canInteract || !captureActiveRef.current) {
        return
      }
      const text = event.clipboardData.getData('text')
      if (!text) {
        return
      }
      event.preventDefault()
      event.stopPropagation()

      cancelActivePaste()
      const pasteRequestId = pasteRequestIdRef.current
      void pasteTextIntoEmulator({
        send: (value) =>
          sendAndroidKeyboard
            ? sendAndroidKeyboard({ kind: 'text', text: value, paste: true })
            : callRuntimeRpc({ kind: 'local' }, 'emulator.type', {
                paste: true,
                text: value,
                worktree: worktreeId
              })
                .then(() => true)
                .catch(() => false),
        text
      }).then((result) => {
        if (pasteRequestIdRef.current === pasteRequestId) {
          showEmulatorKeyboardPasteResult(result)
        }
      })
    },
    [canInteract, cancelActivePaste, sendAndroidKeyboard, worktreeId]
  )

  return {
    enableKeyboardCapture,
    handleBlur,
    handleKeyDown,
    handlePaste,
    keyboardCaptureActive,
    keyboardProxyRef,
    ...keyboardProxyHandlers
  }
}

function showEmulatorKeyboardPasteResult(result: EmulatorKeyboardPasteResult): void {
  if (result.status !== 'rejected' || result.reason === 'empty') {
    return
  }

  if (result.reason === 'too-large') {
    toast.error(
      translate(
        'auto.components.emulator.pane.useEmulatorScreenKeyboard.pasteTooLarge',
        'Paste is too large for emulator keyboard input.'
      )
    )
    return
  }

  toast.error(
    translate(
      'auto.components.emulator.pane.useEmulatorScreenKeyboard.pasteTargetUnavailable',
      'Emulator keyboard paste failed because the device is not ready.'
    )
  )
}
