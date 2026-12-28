import { useCallback, useEffect, useRef, useState } from 'react'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../shared/agent-chat-permission-mode'
import { carryEffort } from '../../../../../shared/native-chat-picker-rules'
import type { SessionOptionDescriptor } from '../../../../../shared/native-chat-session-options'
import type { PickerCommandName } from './composer-commands'
import type { ComposerSettings } from './composer-types'
import { selectedChoice } from './settings-options'
import { effortChangeNoticeText } from './picker-caption-text'
import { rememberPickerRoute } from './route-shortcuts-storage'

type Choice = { value: string; label: string }

/** A model pick in flight: `prior` is the effort before it, so the notice can say what changed. */
type ModelSwitch = {
  model: string
  prior: Choice | null
  phase: 'awaiting-model' | 'writing-effort' | 'settled'
  /** set when the chip closed mid-switch: the carry-over still runs but no notice is shown */
  dismissed: boolean
}

function currentChoice(snapshot: readonly SessionOptionDescriptor[], id: string): Choice | null {
  const descriptor = snapshot.find((entry) => entry.id === id)
  const choice = descriptor ? selectedChoice(descriptor) : undefined
  return choice ? { value: choice.value, label: choice.label } : null
}

function reportedEffortNotice(
  prior: Choice | null,
  snapshot: readonly SessionOptionDescriptor[]
): string | null {
  const reported = currentChoice(snapshot, 'effort')
  if (!prior || !reported || reported.value === prior.value) {
    return null
  }
  return effortChangeNoticeText({
    effort: reported.label,
    model: currentChoice(snapshot, 'model')?.label ?? null
  })
}

/**
 * Model, effort and mode picks for the composer's chips, and the notice each chip shows. A model
 * pick carries the effort across (two writes) and keeps the notice truthful against what the agent
 * reports afterwards; a notice lasts until the next effort pick or until its chip closes.
 */
export function usePickerNotices(
  settings: ComposerSettings | undefined,
  host?: string,
  agent?: string
): {
  modelNotice: string | null
  modeNotice: string | null
  pickModel: (value: string, effort?: string) => Promise<void>
  pickEffort: (value: string) => Promise<void>
  pickMode: (value: string) => Promise<void>
  reportMiss: (command: PickerCommandName, error: string) => void
  clearModelNotice: () => void
  clearModeNotice: () => void
} {
  const [modelNotice, setModelNotice] = useState<string | null>(null)
  const [modeNotice, setModeNotice] = useState<string | null>(null)
  const switching = useRef<ModelSwitch | null>(null)
  const remember = useCallback(
    (acceptedEffort?: string) => {
      if (!settings || !host || !agent) {
        return
      }
      const snapshot = settings.surface.getSnapshot()
      const model = currentChoice(snapshot, 'model')?.value
      const effort = acceptedEffort ?? currentChoice(snapshot, 'effort')?.value
      if (model) {
        rememberPickerRoute(host, { agent, model, ...(effort ? { effort } : {}) })
      }
    },
    [settings, host, agent]
  )

  const advance = useCallback(() => {
    const current = switching.current
    if (!current || !settings) {
      return
    }
    const snapshot = settings.surface.getSnapshot()
    if (current.phase === 'awaiting-model') {
      if (currentChoice(snapshot, 'model')?.value !== current.model) {
        return
      }
      const { write, notice } = carryEffort(current.prior, snapshot)
      if (!current.dismissed) {
        setModelNotice(notice ? effortChangeNoticeText(notice) : null)
      }
      if (write === null) {
        current.phase = 'settled'
        remember()
        return
      }
      current.phase = 'writing-effort'
      const settled = (accepted: boolean) => {
        if (switching.current === current) {
          current.phase = 'settled'
          remember(accepted ? write : undefined)
          advance()
        }
      }
      void settings.setOption('effort', write).then(settled, () => settled(false))
      return
    }
    if (current.phase === 'settled' && !current.dismissed) {
      setModelNotice(reportedEffortNotice(current.prior, snapshot))
    }
  }, [settings, remember])

  // Native chat replaces the surface on render; terminal surfaces notify in place.
  useEffect(() => {
    advance()
    return settings?.surface.subscribe(advance)
  }, [advance, settings])

  const pickModel = useCallback(
    async (value: string, effort?: string) => {
      if (!settings) {
        return
      }
      const snapshot = settings.surface.getSnapshot()
      if (currentChoice(snapshot, 'model')?.value === value) {
        return
      }
      const attempt: ModelSwitch = {
        model: value,
        prior: effort ? { value: effort, label: effort } : currentChoice(snapshot, 'effort'),
        phase: 'awaiting-model',
        dismissed: false
      }
      switching.current = attempt
      setModelNotice(null)
      const applied = await settings.setOption('model', value)
      if (switching.current !== attempt) {
        return
      }
      if (applied) {
        advance()
      } else {
        switching.current = null
      }
    },
    [advance, settings]
  )

  const pickEffort = useCallback(
    async (value: string) => {
      switching.current = null
      setModelNotice(null)
      if (await settings?.setOption('effort', value)) {
        remember(value)
      }
    },
    [settings, remember]
  )

  const pickMode = useCallback(
    async (value: string) => {
      setModeNotice(null)
      await settings?.setOption(AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value)
    },
    [settings]
  )

  const reportMiss = useCallback((command: PickerCommandName, error: string) => {
    if (command === 'mode') {
      setModeNotice(error)
      return
    }
    switching.current = null
    setModelNotice(error)
  }, [])

  const clearModelNotice = useCallback(() => {
    if (switching.current) {
      switching.current.dismissed = true
    }
    setModelNotice(null)
  }, [])
  const clearModeNotice = useCallback(() => setModeNotice(null), [])

  return {
    modelNotice,
    modeNotice,
    pickModel,
    pickEffort,
    pickMode,
    reportMiss,
    clearModelNotice,
    clearModeNotice
  }
}
