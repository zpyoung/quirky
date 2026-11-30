import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { BottomDrawer } from '../components/BottomDrawer'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../src/shared/native-chat-session-options'
import {
  carryEffort,
  modeChipLabel,
  modelChipLabel,
  PICKER_PLAN_MODE_VALUE,
  pickerModeRows,
  pickerModelList,
  settingCaption
} from '../../../src/shared/native-chat-picker-rules'
import {
  currentEffortChoice,
  currentSelectValue,
  effortCarryNotice,
  type PriorEffort
} from './mobile-native-chat-session-option-labels'
import {
  ChoiceRows,
  ComposerPill,
  DescriptorRows,
  MoreModelsRow,
  SessionOptionCaption
} from './MobileNativeChatSessionOptionRows'
import {
  SessionOptionSegments,
  showsSessionOptionAsSegments
} from './MobileNativeChatSessionOptionSegments'
import { ModeRows, pickerModeIcon } from './MobileNativeChatSessionModePicker'
import { sortNativeChatSessionOptions } from '../../../src/shared/native-chat-session-option-snapshot'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../src/shared/agent-chat-permission-mode'
import type { MobileNativeChatSessionOptionsController } from './use-mobile-native-chat-session-options'

export type MobileNativeChatPickerPresentation = { page: string | null; refocus: boolean }

export type MobileNativeChatSessionOptionPickersProps = {
  controller: MobileNativeChatSessionOptionsController
  /** Pickers lock while the agent works — a mid-turn `/model` interleaves with
   *  the agent's own output (desktop parity). */
  isWorking: boolean
  /** A composer send owns the TUI input line until it settles. The host spaces a
   *  send's body and its Enter ~500ms apart, so an apply dispatched inside that
   *  window would be submitted as part of the user's prompt. The composer blocks
   *  the reverse direction on `pendingId`; this is the same guard mirrored. */
  sendInFlight?: boolean
}

type PresentationProps = {
  presentation: MobileNativeChatPickerPresentation | null
  onNavigate: (page: string | null) => void
  /** A pill opened its drawer; fires before the keyboard is dismissed. */
  onDrawerOpen: (page: string) => void
  /** The drawer's sheet has fully left the screen, however it closed. */
  onDrawerAfterClose?: () => void
}

type EffortCarryState = { prior: PriorEffort; model: string }

/** The model pill and the mode pill, each opening its own bottom drawer. */
export function MobileNativeChatSessionOptionPickers({
  controller,
  isWorking,
  sendInFlight = false,
  presentation,
  onNavigate,
  onDrawerOpen,
  onDrawerAfterClose
}: MobileNativeChatSessionOptionPickersProps & PresentationProps): React.JSX.Element | null {
  const { snapshot, pendingId } = controller
  const [moreOpen, setMoreOpen] = useState(false)
  const [carry, setCarry] = useState<EffortCarryState | null>(null)
  const [noticeDismissed, setNoticeDismissed] = useState(false)
  const model = snapshot.find((descriptor) => descriptor.category === 'model')
  const permission = snapshot.find(
    (descriptor) => descriptor.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID
  )
  const effort = snapshot.find((descriptor) => descriptor.id === 'effort')
  const modelCurrent = currentSelectValue(snapshot, 'model')

  // The carried effort is written once the snapshot reports the new model, so both lanes agree on
  // what the new model offers; the terminal lane has just dropped its remembered values for it.
  const writtenForModelRef = useRef<string | null>(null)
  useEffect(() => {
    if (
      !carry ||
      writtenForModelRef.current === carry.model ||
      pendingId !== null ||
      modelCurrent !== carry.model
    ) {
      return
    }
    writtenForModelRef.current = carry.model
    const { write } = carryEffort(carry.prior, snapshot)
    if (write !== null) {
      void controller.setOption('effort', write)
    }
  }, [carry, controller, modelCurrent, pendingId, snapshot])

  // Plan is offered only when the host's own list names it.
  const planModeAvailable =
    permission?.kind.type === 'select' &&
    permission.kind.choices.some((choice) => choice.value === PICKER_PLAN_MODE_VALUE)
  const modeRows = pickerModeRows(snapshot, planModeAvailable)
  const modelLabel = modelChipLabel(snapshot)
  if (modelLabel === null && modeRows.length === 0) {
    return null
  }
  const modeChip = modeChipLabel(snapshot)
  const modelPageId =
    model?.id ?? snapshot.find((descriptor) => descriptor.id !== permission?.id)?.id
  const requested = snapshot.find((descriptor) => descriptor.id === presentation?.page)
  const drawer =
    requested === undefined
      ? null
      : requested.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID
        ? modeRows.length > 0
          ? 'mode'
          : null
        : modelLabel !== null
          ? 'model'
          : null
  const busy = pendingId !== null || sendInFlight
  // The permission mode applies from the next send, so a running turn never locks it.
  const locked = isWorking || busy
  // Hidden while a carried write is still due and unsent, so the stale effort never flashes.
  const carryWriteDue = carry ? carryEffort(carry.prior, snapshot).write !== null : false
  const notice =
    carry &&
    !noticeDismissed &&
    pendingId === null &&
    (!carryWriteDue || writtenForModelRef.current === carry.model)
      ? effortCarryNotice(carry, snapshot)
      : null

  const modeCaption = permission ? settingCaption(permission) : null
  const modeLocked = busy || permission?.settable === false

  const closePicker = (): void => {
    setNoticeDismissed(true)
    setMoreOpen(false)
    onNavigate(null)
  }
  const applyOption = (descriptor: SessionOptionDescriptor, value: SessionOptionValue): void => {
    if (descriptor.id === 'effort') {
      setCarry(null)
    }
    // Re-picking the tracked value is a no-op — never re-dispatch it.
    if (
      descriptor.valueSource !== 'unknown' &&
      descriptor.kind.type === 'select' &&
      descriptor.kind.currentValue === value
    ) {
      return
    }
    const prior = currentEffortChoice(snapshot)
    if (descriptor.id === 'model' && typeof value === 'string' && prior) {
      writtenForModelRef.current = null
      setNoticeDismissed(false)
      setCarry({ prior, model: value })
    }
    void controller.setOption(descriptor.id, value).then((applied) => {
      if (!applied && descriptor.id === 'model') {
        setCarry(null)
      }
    })
  }
  const applyMode = (value: string): void => {
    if (!permission || permission.kind.type !== 'select' || !permission.settable) {
      return
    }
    if (permission.valueSource !== 'unknown' && permission.kind.currentValue === value) {
      closePicker()
      return
    }
    // A mode pick shows at once; its write may wait behind a starting agent.
    closePicker()
    void controller.setOption(permission.id, value)
  }
  const invokeAction = (descriptor: SessionOptionDescriptor): void => {
    void controller.invokeAction(descriptor.id).then((invoked) => {
      if (invoked) {
        closePicker()
      }
    })
  }

  const ModePillIcon = modeChip ? pickerModeIcon(modeChip.iconName) : pickerModeIcon('Hand')
  const modeLabel = modeChip?.label ?? 'Mode'

  return (
    <View style={styles.pillSlot}>
      {modelPageId && modelLabel ? (
        <ComposerPill
          label={modelLabel}
          accessibleName={`Model, ${modelLabel}`}
          disabled={busy}
          onPress={() => {
            onDrawerOpen(modelPageId)
            Keyboard.dismiss()
          }}
        />
      ) : null}
      {permission && modeRows.length > 0 ? (
        <ComposerPill
          label={modeLabel}
          icon={ModePillIcon}
          warning={modeChip?.warning === true}
          accessibleName={`Mode, ${modeLabel}`}
          disabled={busy}
          onPress={() => {
            onDrawerOpen(permission.id)
            Keyboard.dismiss()
          }}
        />
      ) : null}
      <BottomDrawer
        visible={drawer !== null}
        onClose={closePicker}
        onAfterClose={() => {
          setNoticeDismissed(true)
          setMoreOpen(false)
          onDrawerAfterClose?.()
        }}
      >
        {drawer ? (
          <View style={styles.sheet}>
            <View style={styles.sheetHeader}>
              <Pressable
                accessibilityLabel="Close picker"
                accessibilityRole="button"
                style={({ pressed }) => [styles.sheetNav, pressed && styles.pressed]}
                onPress={closePicker}
                hitSlop={8}
              >
                <X size={18} color={colors.textSecondary} strokeWidth={2.2} />
              </Pressable>
              <Text style={styles.sheetTitle}>{drawer === 'mode' ? 'Mode' : 'Model'}</Text>
              <View style={styles.sheetHeaderSide}>
                {pendingId !== null ? (
                  <ActivityIndicator size="small" color={colors.textSecondary} />
                ) : null}
              </View>
            </View>
            {drawer === 'mode' ? (
              <>
                <View style={styles.group}>
                  <ModeRows rows={modeRows} disabled={modeLocked} onPick={applyMode} />
                </View>
                {modeCaption ? <SessionOptionCaption>{modeCaption}</SessionOptionCaption> : null}
              </>
            ) : (
              <ModelDrawerBody
                snapshot={snapshot}
                model={model}
                effort={effort}
                locked={locked}
                notice={notice}
                moreOpen={moreOpen}
                onToggleMore={() => setMoreOpen((open) => !open)}
                onSetOption={applyOption}
                onInvokeAction={invokeAction}
              />
            )}
          </View>
        ) : null}
      </BottomDrawer>
    </View>
  )
}

function captionsOf(descriptor: SessionOptionDescriptor, extra: readonly (string | null)[] = []) {
  const caption = descriptor.action ? null : settingCaption(descriptor)
  return [caption, ...extra].filter((line): line is string => line !== null)
}

/** Models, then effort and the agent's other settings, then the agent's own command rows. */
function ModelDrawerBody({
  snapshot,
  model,
  effort,
  locked,
  notice,
  moreOpen,
  onToggleMore,
  onSetOption,
  onInvokeAction
}: {
  snapshot: readonly SessionOptionDescriptor[]
  model: SessionOptionDescriptor | undefined
  effort: SessionOptionDescriptor | undefined
  locked: boolean
  notice: string | null
  moreOpen: boolean
  onToggleMore: () => void
  onSetOption: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
  onInvokeAction: (descriptor: SessionOptionDescriptor) => void
}): React.JSX.Element {
  const { top, more, current } = pickerModelList(snapshot)
  const extras = sortNativeChatSessionOptions(snapshot).filter(
    (descriptor) => descriptor.id !== 'effort' && !descriptor.action
  )
  const commands = snapshot.filter((descriptor) => descriptor.action)
  const modelLocked = locked || model?.settable === false
  const ordered = [...(effort && !effort.action ? [effort] : []), ...extras]
  return (
    <>
      {top.length > 0 && model ? (
        <>
          <View style={styles.group}>
            <ChoiceRows
              grouped
              choices={top}
              currentValue={current ?? undefined}
              disabled={modelLocked}
              dividedLast={more.length > 0}
              onPick={(value) => onSetOption(model, value)}
            />
            {more.length > 0 ? (
              <>
                <MoreModelsRow
                  count={more.length}
                  expanded={moreOpen}
                  divided={moreOpen}
                  onPress={onToggleMore}
                />
                {moreOpen ? (
                  <ChoiceRows
                    grouped
                    choices={more}
                    currentValue={current ?? undefined}
                    disabled={modelLocked}
                    onPick={(value) => onSetOption(model, value)}
                  />
                ) : null}
              </>
            ) : null}
          </View>
          {captionsOf(model).map((line) => (
            <SessionOptionCaption key={line}>{line}</SessionOptionCaption>
          ))}
        </>
      ) : null}
      {ordered.map((descriptor) => {
        const lines = captionsOf(descriptor, [descriptor === effort ? notice : null])
        if (showsSessionOptionAsSegments(descriptor)) {
          return (
            <SessionOptionSegments
              key={descriptor.id}
              descriptor={descriptor}
              disabled={locked}
              captions={lines}
              onSetOption={(value) => onSetOption(descriptor, value)}
            />
          )
        }
        return (
          <View key={descriptor.id} style={styles.setting}>
            {descriptor.kind.type === 'select' ? (
              <Text style={styles.settingLabel}>{descriptor.label}</Text>
            ) : null}
            <View style={styles.group}>
              <DescriptorRows
                descriptor={descriptor}
                disabled={locked}
                grouped
                onSetOption={(value) => onSetOption(descriptor, value)}
                onInvokeAction={() => onInvokeAction(descriptor)}
              />
            </View>
            {lines.map((line) => (
              <SessionOptionCaption key={line}>{line}</SessionOptionCaption>
            ))}
          </View>
        )
      })}
      {commands.length > 0 ? (
        <View style={[styles.group, styles.setting]}>
          {commands.map((descriptor) => (
            <DescriptorRows
              key={descriptor.id}
              descriptor={descriptor}
              disabled={locked}
              grouped
              onSetOption={(value) => onSetOption(descriptor, value)}
              onInvokeAction={() => onInvokeAction(descriptor)}
            />
          ))}
        </View>
      ) : null}
    </>
  )
}

const styles = StyleSheet.create({
  // The action row's only shrinkable item: a long label truncates before it pushes Send off.
  pillSlot: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  sheet: {
    paddingBottom: spacing.xs
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: spacing.lg
  },
  sheetTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.titleSize,
    fontWeight: '700',
    textAlign: 'center'
  },
  sheetNav: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  sheetHeaderSide: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  group: {
    overflow: 'hidden',
    borderRadius: radii.card,
    backgroundColor: colors.bgRaised
  },
  setting: {
    marginTop: spacing.md
  },
  settingLabel: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.xs,
    paddingBottom: 6
  },
  pressed: {
    opacity: 0.7
  }
})
