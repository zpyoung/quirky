import { useCallback, useState } from 'react'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../shared/agent-chat-permission-mode'
import {
  matchPickerCommandArgument,
  nextCycledMode
} from '../../../../../shared/native-chat-picker-rules'
import { ModeChip } from './ModeChip'
import { ModelChip } from './ModelChip'
import type { PickerCommandName } from './composer-commands'
import type { ComposerProps } from './composer-types'
import { usePickerNotices } from './picker-notice'

export function useComposerProfile({
  chat,
  settings,
  fixedPermissionLabel,
  engineChoice,
  harness,
  planModeAvailable,
  setNotice
}: {
  chat: boolean
  settings: ComposerProps['settings']
  fixedPermissionLabel: ComposerProps['fixedPermissionLabel']
  engineChoice: ComposerProps['engineChoice']
  harness: ComposerProps['harness']
  planModeAvailable: boolean
  setNotice(message: string): void
}) {
  const [openChip, setOpenChip] = useState<'model' | 'mode' | null>(null)
  const [focusControl, setFocusControl] = useState<PickerCommandName | 'harness' | null>(null)
  const picks = usePickerNotices(
    settings,
    harness?.hostId ?? engineChoice?.hostId,
    harness?.harnesses.find((row) => row.isCurrent)?.agent ?? engineChoice?.current ?? undefined
  )
  const permissionFixed = fixedPermissionLabel !== undefined

  const openPicker = useCallback((command: PickerCommandName | 'harness') => {
    setFocusControl(command)
    setOpenChip(command === 'mode' ? 'mode' : 'model')
  }, [])

  const changeChip = (chip: 'model' | 'mode', next: boolean) => {
    setOpenChip((current) => (next ? chip : current === chip ? null : current))
    if (!next) {
      setFocusControl(null)
      if (chip === 'model') {
        picks.clearModelNotice()
      } else {
        picks.clearModeNotice()
      }
    }
  }

  const runPickerCommand = (command: PickerCommandName, argument: string | null) => {
    if (!settings || (command === 'mode' && permissionFixed)) {
      return
    }
    if (argument === null) {
      openPicker(command)
      return
    }
    const result = matchPickerCommandArgument(
      settings.surface.getSnapshot(),
      command,
      argument,
      planModeAvailable
    )
    if ('error' in result) {
      picks.reportMiss(command, result.error)
      openPicker(command)
    } else if (command === 'model') {
      void picks.pickModel(result.value)
    } else if (command === 'effort') {
      void picks.pickEffort(result.value)
    } else {
      void picks.pickMode(result.value)
    }
  }

  const cyclePermissionMode =
    chat && settings && !permissionFixed
      ? () => {
          const next = nextCycledMode(settings.surface.getSnapshot(), planModeAvailable)
          if (next === null) {
            setNotice('Permission modes are not available right now.')
            return
          }
          void settings.setOption(AGENT_CHAT_PERMISSION_MODE_OPTION_ID, next)
        }
      : undefined

  const profileControls = chat ? (
    <>
      {settings ? (
        <ModelChip
          settings={settings}
          {...(engineChoice ? { engineChoice } : {})}
          {...(harness ? { harness } : {})}
          open={openChip === 'model'}
          onOpenChange={(next) => changeChip('model', next)}
          focusControl={focusControl === 'mode' ? null : focusControl}
          notice={picks.modelNotice}
          onPickModel={(value, effort) => void picks.pickModel(value, effort)}
          onPickEffort={(value) => void picks.pickEffort(value)}
        />
      ) : null}
      {permissionFixed ? (
        <span className="shrink-0 px-1 text-xs text-muted-foreground">{fixedPermissionLabel}</span>
      ) : settings ? (
        <ModeChip
          settings={settings}
          planModeAvailable={planModeAvailable}
          open={openChip === 'mode'}
          onOpenChange={(next) => changeChip('mode', next)}
          focusMode={focusControl === 'mode'}
          notice={picks.modeNotice}
          onPickMode={(value) => void picks.pickMode(value)}
        />
      ) : null}
    </>
  ) : null

  return {
    permissionFixed,
    pickerOpen: openChip !== null,
    openPicker,
    runPickerCommand,
    cyclePermissionMode,
    profileControls
  }
}
