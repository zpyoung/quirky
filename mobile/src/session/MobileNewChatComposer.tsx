import { useContext, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { formatAgentTypeLabel } from '../../../src/shared/agent-type-label'
import { isPluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'
import { BottomDrawer } from '../components/BottomDrawer'
import { MobileAgentIcon } from '../components/MobileAgentIcon'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { TEXT_INPUT_FONT_SIZE } from '../platform/text-input-font-size'
import { colors, radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import { useHostDescriptor } from '../transport/host-descriptor-store'
import { MobilePluginAgentTag } from './MobilePluginAgentTag'
import { MobilePluginAgentUnavailableNotice } from './MobilePluginAgentUnavailableNotice'
import { mobilePluginAgentUnavailable } from './mobile-plugin-agent-unavailable'
import { useMobileChatHostName } from './mobile-chat-host-name'
import { useMobileHostAgentFeed } from './use-mobile-host-agent-feed'
import { MobileHostIdContext, useMobileScreenAgentHostId } from './use-mobile-plugin-agent'
import { mobilePluginAgentName } from './mobile-host-agent-directory'
import { openChatEngines, type MobileNewTabChatOption } from './mobile-new-tab-agent-options'
import {
  attemptForSubmission,
  attemptHeldAfter,
  newChatLaunch,
  newChatSubmissionKey,
  NEW_CHAT_NO_ENGINE_MESSAGE,
  type HeldNewChatAttempt
} from './mobile-new-chat-launch'
import type { NewTabChatLaunch } from './new-tab-agent-host-launch'
import { useMobileAgentLaunchOptions } from './use-mobile-agent-launch-options'

type SendOutcome =
  | 'created'
  | 'accepted'
  | 'busy'
  | 'unavailable'
  | 'reported-failure'
  | 'unknown'
  | undefined

export type MobileNewChatComposerProps = {
  /** The Chat entry as it was tapped; null while the composer is closed. */
  start: MobileNewTabChatOption | null
  /** The host lists plugin agents, so the choices follow its list while the composer is open. */
  pluginAgentsSupported?: boolean
  client: RpcClient | null
  worktreeId: string
  onClose: () => void
  /** Starts the chat. Nothing exists before this runs. */
  onSend: (engine: string, launch: NewTabChatLaunch) => Promise<SendOutcome>
}

/** The screen before a chat exists: engine, model and effort are picked here, and Send starts it. */
export function MobileNewChatComposer(props: MobileNewChatComposerProps) {
  useMobileColorScheme()
  const lastStart = useRef(props.start)
  if (props.start) {
    lastStart.current = props.start
  }
  const start = props.start ?? lastStart.current
  return (
    <BottomDrawer visible={props.start !== null} onClose={props.onClose} fillAvailable>
      {start ? <NewChatComposerBody {...props} start={start} /> : null}
    </BottomDrawer>
  )
}

function NewChatComposerBody({
  start,
  pluginAgentsSupported,
  client,
  worktreeId,
  onClose,
  onSend
}: MobileNewChatComposerProps & { start: MobileNewTabChatOption }) {
  useMobileColorScheme()
  const [engine, setEngine] = useState(start.engine)
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  // Held across sends so a retry of an unconfirmed launch replays it rather than starting another.
  const heldAttempt = useRef<HeldNewChatAttempt | null>(null)
  const options = useMobileAgentLaunchOptions({
    client,
    worktreeId,
    engine,
    ...(start.model ? { startModel: start.model } : {})
  })
  const t = useMobileTranslation()
  const hostId = useContext(MobileHostIdContext)
  const hostName = useMobileChatHostName(
    useHostDescriptor(hostId ?? undefined)?.machineName ?? 'this host'
  )
  const agentHostId = useMobileScreenAgentHostId()
  const hostAgents = useMobileHostAgentFeed(
    client,
    hostId,
    pluginAgentsSupported === true || start.pluginAgents !== undefined
  )
  const engines = openChatEngines(start, hostAgents?.agents, engine)
  // The live list's name, else the one the Chat entry was read with; undefined for a built-in.
  const pluginName = (agent: string): string | undefined =>
    isPluginAgentId(agent)
      ? (hostAgents?.agents?.get(agent)?.displayName ??
        start.pluginAgents?.find((plugin) => plugin.agent === agent)?.name ??
        mobilePluginAgentName(agent, agentHostId) ??
        agent)
      : undefined
  const unavailable = mobilePluginAgentUnavailable({
    agent: engine,
    name: (engine && pluginName(engine)) || (engine ?? ''),
    hostName,
    snapshot: hostAgents
  })
  const canSend = engine !== null && message.trim().length > 0 && !sending && unavailable === null

  async function send(): Promise<void> {
    if (engine === null || !canSend) {
      return
    }
    setSending(true)
    setError('')
    const submission = {
      message: message.trim(),
      model: options.picks.model,
      effort: options.picks.effort
    }
    const key = newChatSubmissionKey({ engine, ...submission })
    const attempt = attemptForSubmission(heldAttempt.current, key, engine)
    const outcome = await onSend(engine, newChatLaunch({ ...submission, attempt }))
    setSending(false)
    heldAttempt.current = attemptHeldAfter(outcome, key, attempt)
    if (outcome === 'accepted') {
      onClose()
    } else if (outcome === 'busy') {
      setError('Another tab is opening. Try again in a moment.')
    } else if (outcome === 'unknown') {
      setError("Couldn't confirm the chat started. Send again to check.")
    } else {
      // The host's reason is already on screen as a toast; the message stays so Send can retry.
      setError("Couldn't start the chat.")
    }
  }

  return (
    <View style={styles.body}>
      <View style={styles.header}>
        <Text style={styles.title}>New chat</Text>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll}>
        {engine === null ? (
          <Text style={styles.noEngine}>{NEW_CHAT_NO_ENGINE_MESSAGE}</Text>
        ) : (
          <>
            <ChipRow label="Engine">
              {engines.map((candidate) => (
                <Chip
                  key={candidate}
                  selected={candidate === engine}
                  disabled={sending}
                  onPress={() => setEngine(candidate)}
                  label={pluginName(candidate) ?? formatAgentTypeLabel(candidate)}
                  icon={<MobileAgentIcon agentId={candidate} size={14} />}
                  tag={pluginName(candidate) ? <MobilePluginAgentTag /> : null}
                />
              ))}
            </ChipRow>
            <DescriptorChips
              descriptor={options.descriptors.model}
              label="Model"
              disabled={sending}
              pick={(value) => options.pick('model', value)}
            />
            <DescriptorChips
              descriptor={options.descriptors.effort}
              label="Effort"
              disabled={sending}
              pick={(value) => options.pick('effort', value)}
            />
          </>
        )}
      </ScrollView>
      {engines.some(isPluginAgentId) ? (
        <Text style={styles.viewNote}>
          {t('session.pluginAgent.viewNote', 'Custom chat views only show on the desktop.')}
        </Text>
      ) : null}
      {unavailable ? <MobilePluginAgentUnavailableNotice unavailable={unavailable} /> : null}
      <TextInput
        style={styles.input}
        value={message}
        onChangeText={setMessage}
        placeholder="Message"
        placeholderTextColor={colors.textMuted}
        selectionColor={colors.accent}
        editable={engine !== null && !sending}
        multiline
        autoFocus={engine !== null}
        accessibilityLabel="Message"
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        <Pressable
          style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
          onPress={onClose}
          accessibilityRole="button"
        >
          <Text style={styles.cancelText}>Cancel</Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => [
            styles.send,
            pressed && styles.pressed,
            !canSend && styles.sendDisabled
          ]}
          disabled={!canSend}
          onPress={() => void send()}
          accessibilityRole="button"
          accessibilityLabel="Send"
        >
          {sending ? (
            <ActivityIndicator size="small" color={colors.onAccent} />
          ) : (
            <Text style={styles.sendText}>Send</Text>
          )}
        </Pressable>
      </View>
    </View>
  )
}

function DescriptorChips({
  descriptor,
  label,
  disabled,
  pick
}: {
  descriptor: SessionOptionDescriptor | undefined
  label: string
  disabled: boolean
  pick: (value: string) => void
}) {
  useMobileColorScheme()
  if (!descriptor || descriptor.kind.type !== 'select') {
    return null
  }
  const { choices, currentValue } = descriptor.kind
  return (
    <ChipRow label={label}>
      {choices.map((choice) => (
        <Chip
          key={choice.value}
          selected={choice.value === currentValue}
          disabled={disabled}
          onPress={() => pick(choice.value)}
          label={choice.label}
        />
      ))}
    </ChipRow>
  )
}

function ChipRow({ label, children }: { label: string; children: React.ReactNode }) {
  useMobileColorScheme()
  return (
    <View style={styles.chipGroup}>
      <Text style={styles.chipGroupLabel}>{label}</Text>
      <View style={styles.chips}>{children}</View>
    </View>
  )
}

function Chip({
  label,
  icon,
  tag,
  selected,
  disabled,
  onPress
}: {
  label: string
  icon?: React.ReactNode
  tag?: React.ReactNode
  selected: boolean
  disabled: boolean
  onPress: () => void
}) {
  useMobileColorScheme()
  return (
    <Pressable
      style={({ pressed }) => [
        styles.chip,
        selected && styles.chipSelected,
        pressed && styles.pressed
      ]}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      {icon}
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
      {tag}
    </Pressable>
  )
}

const styles = themedStyleSheet(() => ({
  body: {
    flex: 1,
    gap: spacing.md
  },
  header: {
    paddingHorizontal: spacing.xs
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.textPrimary
  },
  scroll: {
    flexGrow: 0,
    maxHeight: 260
  },
  viewNote: {
    fontSize: 12,
    color: colors.textMuted,
    paddingHorizontal: spacing.xs
  },
  noEngine: {
    fontSize: 13,
    color: colors.textMuted,
    paddingHorizontal: spacing.xs
  },
  chipGroup: {
    gap: spacing.xs,
    marginBottom: spacing.md
  },
  chipGroupLabel: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.textMuted,
    paddingHorizontal: spacing.xs
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs + 2,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  chipSelected: {
    borderColor: colors.accent,
    backgroundColor: colors.bgRaised
  },
  chipText: {
    fontSize: 13,
    color: colors.textSecondary
  },
  chipTextSelected: {
    color: colors.textPrimary,
    fontWeight: '600'
  },
  input: {
    flex: 1,
    minHeight: 96,
    backgroundColor: colors.bgRaised,
    color: colors.textPrimary,
    borderRadius: radii.input,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    fontSize: TEXT_INPUT_FONT_SIZE,
    textAlignVertical: 'top',
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  error: {
    fontSize: 12,
    color: colors.statusRed,
    paddingHorizontal: spacing.xs
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm
  },
  cancel: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.button
  },
  cancelText: {
    fontSize: 14,
    color: colors.textSecondary
  },
  send: {
    minWidth: 72,
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.button,
    backgroundColor: colors.accent
  },
  sendDisabled: {
    opacity: 0.4
  },
  sendText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.onAccent
  },
  pressed: {
    opacity: 0.72
  }
}))
