import { useLayoutEffect, useRef, useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { Bell, SunMoon } from 'lucide-react-native'

import { AgentStateDot } from './AgentStateDot'
import { ConfirmContent } from './ConfirmContent'
import { LoadingSpinner } from './LoadingSpinner'
import { MobileLoadErrorState } from './MobileLoadErrorState'
import { MobileRichMarkdownToolbar } from './MobileRichMarkdownToolbar'
import { MobileSearchField } from './MobileSearchField'
import { MobileSegmentedControl } from './MobileSegmentedControl'
import { MobileSwitch } from './MobileSwitch'
import { PickerListContent, type PickerListItem } from './PickerListContent'
import { SetupHookTrustContent, type SetupTrustPrompt } from './SetupHookTrustContent'
import { StatusDot } from './StatusDot'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { NotificationDeliverySection } from '../notifications/NotificationDeliverySection'
import type { NotificationDeliveryPreferences } from '../notifications/notification-delivery-preferences'
import { SettingsNavRow } from '../settings/SettingsNavRow'
import {
  applyMobileColorScheme,
  colors,
  radii,
  spacing,
  typography,
  type MobileColorScheme
} from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { ConnectionState } from '../transport/types'
import type { AgentDotState } from '../worktree/agent-row-display'

export type MobilePreviewProps = {
  theme: MobileColorScheme
  width: 'regular' | 'narrow'
  state: 'populated' | 'long' | 'empty' | 'loading' | 'error' | 'disconnected'
}

type AgentRow = { id: string; label: string; detail: string; dot: AgentDotState }

const WORKSPACES: PickerListItem[] = [
  { id: 'quirky', label: 'quirky', detail: 'ui-quality-gate · MacBook Pro' },
  { id: 'release-train', label: 'release-train', detail: 'feat/upstream-port · MacBook Pro' },
  { id: 'mobile-web', label: 'mobile-web', detail: 'fix/gallery-shell · Studio' },
  { id: 'docs', label: 'docs', detail: 'main · MacBook Pro' }
]

const LONG_WORKSPACES: PickerListItem[] = [
  ...WORKSPACES,
  {
    id: 'upstream-port-2026',
    label: 'upstream-port-2026-quarterly-cleanup-with-very-long-name',
    detail: 'chore/long-workspace-names · MacBook Pro'
  },
  { id: 'agent-history', label: 'agent-history', detail: 'feat/history-search · MacBook Pro' },
  { id: 'terminal-webview', label: 'terminal-webview', detail: 'fix/webview-resizing · Studio' },
  { id: 'voice-settings', label: 'voice-settings', detail: 'feat/voice-onboarding · MacBook Pro' }
]

const POPULATED_AGENTS: AgentRow[] = [
  {
    id: 'agent-1',
    label: 'Gallery shell',
    detail: 'Working · editing MobilePreview.tsx',
    dot: 'working'
  },
  { id: 'agent-2', label: 'Picker list', detail: 'Needs you · choose a workspace', dot: 'waiting' },
  { id: 'agent-3', label: 'Theme tokens', detail: 'Done · 2m ago', dot: 'done' },
  { id: 'agent-4', label: 'Lint pass', detail: 'Failed · 1 error', dot: 'failed' }
]

const LONG_AGENTS: AgentRow[] = [
  ...POPULATED_AGENTS,
  {
    id: 'agent-5',
    label: 'Screenshot matrix',
    detail: 'Monitoring background tasks',
    dot: 'monitoring'
  },
  { id: 'agent-6', label: 'Evidence gate', detail: 'Blocked · waiting on host', dot: 'blocked' }
]

const TRUST_PROMPT: SetupTrustPrompt = {
  repoId: 'quirky',
  repoName: 'quirky',
  scriptContent: 'pnpm install\npnpm build',
  contentHash: '9f2c41aa',
  previouslyApproved: false
}

function connectionFor(state: MobilePreviewProps['state']): {
  dot: ConnectionState
  label: string
} {
  switch (state) {
    case 'disconnected':
      return { dot: 'disconnected', label: "Can't reach your Mac" }
    case 'error':
      return { dot: 'reconnecting', label: 'Reconnecting…' }
    case 'loading':
      return { dot: 'connecting', label: 'Connecting…' }
    default:
      return { dot: 'connected', label: 'Connected · MacBook Pro' }
  }
}

export function MobilePreview({ theme, width, state: initialState }: MobilePreviewProps) {
  const [state, setState] = useState(initialState)
  useMobileColorScheme()
  useLayoutEffect(() => {
    applyMobileColorScheme(theme)
  }, [theme])

  const isNarrow = width === 'narrow'
  const connection = connectionFor(state)
  const [query, setQuery] = useState('')
  const [selectedWorkspace, setSelectedWorkspace] = useState('quirky')
  const [selectedAgent, setSelectedAgent] = useState('agent-1')
  const [appearance, setAppearance] = useState<'system' | 'light' | 'dark'>('system')
  const [showAppearance, setShowAppearance] = useState(false)
  const [showNotifications, setShowNotifications] = useState(true)
  const [reduceMotion, setReduceMotion] = useState(false)
  const [notifications, setNotifications] = useState<NotificationDeliveryPreferences>({
    onlyWhenDesktopAway: true,
    sound: true,
    suppressWhileViewing: true
  })
  const [note, setNote] = useState('')
  const [lastCommand, setLastCommand] = useState<string | null>(null)
  const [confirmVisible, setConfirmVisible] = useState(true)
  const [removeNotice, setRemoveNotice] = useState<string | null>(null)
  const confirmFiredRef = useRef(false)
  const [trustOutcome, setTrustOutcome] = useState<string | null>(null)

  const allWorkspaces = state === 'empty' ? [] : state === 'long' ? LONG_WORKSPACES : WORKSPACES
  const needle = query.trim().toLowerCase()
  const workspaces = needle
    ? allWorkspaces.filter((item) =>
        `${item.label} ${item.detail ?? ''}`.toLowerCase().includes(needle)
      )
    : allWorkspaces

  const baseAgents = state === 'empty' ? [] : state === 'long' ? LONG_AGENTS : POPULATED_AGENTS
  const agents =
    state === 'disconnected'
      ? baseAgents.map((agent) => ({ ...agent, dot: 'unverifiable' as const }))
      : baseAgents

  const appearanceLabel =
    appearance === 'system' ? 'System' : appearance === 'light' ? 'Light' : 'Dark'

  return (
    <View style={[styles.root, isNarrow && styles.rootNarrow]}>
      <View style={styles.header}>
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Quirky</Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {connection.label}
          </Text>
        </View>
        <StatusDot state={connection.dot} />
      </View>

      {state === 'disconnected' ? (
        <View style={styles.banner} accessibilityRole="alert">
          <Text style={styles.bannerText}>Disconnected. Showing the last known activity.</Text>
          <NeedsYouButton
            label="Retry connection"
            tone="primary"
            onPress={() => setState('populated')}
          />
        </View>
      ) : null}

      <View>
        <Text style={styles.groupHeading}>Agents</Text>
        <View style={styles.panel}>
          {state === 'loading' ? (
            <View style={styles.stateRow}>
              <LoadingSpinner size={18} color={colors.accent} />
              <Text style={styles.stateRowText}>Loading activity…</Text>
            </View>
          ) : agents.length === 0 ? (
            <Text style={styles.emptyText}>No agents running. Start one from a workspace.</Text>
          ) : (
            agents.map((agent, index) => (
              <View key={agent.id}>
                {index > 0 ? <View style={styles.separator} /> : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: agent.id === selectedAgent }}
                  style={({ pressed }) => [
                    styles.agentRow,
                    agent.id === selectedAgent && styles.agentRowSelected,
                    pressed && styles.agentRowPressed
                  ]}
                  onPress={() => setSelectedAgent(agent.id)}
                >
                  <AgentStateDot state={agent.dot} />
                  <View style={styles.rowCopy}>
                    <Text style={styles.rowLabel} numberOfLines={1}>
                      {agent.label}
                    </Text>
                    <Text style={styles.rowDetail} numberOfLines={isNarrow ? 1 : 2}>
                      {agent.detail}
                    </Text>
                  </View>
                </Pressable>
              </View>
            ))
          )}
        </View>
      </View>

      {state !== 'empty' && (
        <View>
          <Text style={styles.groupHeading}>Note</Text>
          <View style={styles.composer}>
            <MobileRichMarkdownToolbar
              editable
              wrap
              onCommand={(command) => setLastCommand(command)}
            />
            <TextInput
              style={styles.noteInput}
              value={note}
              onChangeText={setNote}
              placeholder="Add a note for this workspace…"
              placeholderTextColor={colors.textMuted}
              accessibilityLabel="Note"
              returnKeyType="done"
            />
            {lastCommand ? (
              <Text style={styles.outcome} accessibilityLiveRegion="polite">
                Last command: {lastCommand}
              </Text>
            ) : null}
          </View>
        </View>
      )}

      <View>
        {state !== 'empty' && (
          <MobileSearchField
            value={query}
            onChangeText={setQuery}
            placeholder="Search workspaces"
            accessibilityLabel="Search workspaces"
            onClear={() => setQuery('')}
          />
        )}
        {state === 'loading' ? (
          <View style={styles.stateRow}>
            <LoadingSpinner size={18} color={colors.accent} />
            <Text style={styles.stateRowText}>Loading workspaces…</Text>
          </View>
        ) : state === 'error' ? (
          <View>
            <MobileLoadErrorState
              message="Couldn't load your workspaces."
              onRetry={() => setState('populated')}
            />
          </View>
        ) : (
          <View>
            {workspaces.length > 0 ? (
              <PickerListContent
                title="Workspace"
                items={workspaces}
                selectedId={selectedWorkspace}
                onSelect={(item) => setSelectedWorkspace(item.id)}
              />
            ) : (
              <View style={styles.emptyPanel}>
                <Text style={styles.emptyText}>
                  {state === 'empty'
                    ? 'No workspaces yet. Create one to get started.'
                    : `No matches for “${query.trim()}”.`}
                </Text>
                {state === 'empty' ? (
                  <NeedsYouButton
                    label="Create workspace"
                    tone="primary"
                    onPress={() => {
                      setQuery('')
                      setState('populated')
                    }}
                  />
                ) : (
                  <NeedsYouButton label="Clear search" onPress={() => setQuery('')} />
                )}
              </View>
            )}
          </View>
        )}
      </View>

      <View>
        <Text style={styles.groupHeading}>Preferences</Text>
        <View style={styles.panel}>
          <SettingsNavRow
            icon={<SunMoon size={18} color={colors.textSecondary} />}
            label="Appearance"
            value={appearanceLabel}
            accessibilityRole="button"
            onPress={() => setShowAppearance((open) => !open)}
          />
          {showAppearance ? (
            <View style={styles.appearanceControls}>
              <MobileSegmentedControl
                segments={[
                  { value: 'system', label: 'System' },
                  { value: 'light', label: 'Light' },
                  { value: 'dark', label: 'Dark' }
                ]}
                selected={appearance}
                onSelect={(value) => setAppearance(value)}
                fill
                testIDPrefix="gallery-appearance-"
              />
            </View>
          ) : null}
          <View style={styles.separator} />
          <SettingsNavRow
            icon={<Bell size={18} color={colors.textSecondary} />}
            label="Notifications"
            value={showNotifications ? 'Delivery shown' : 'Delivery hidden'}
            accessibilityRole="button"
            onPress={() => setShowNotifications((open) => !open)}
          />
          <View style={styles.separator} />
          <View style={styles.switchRow}>
            <Text style={styles.rowLabel}>Reduce motion</Text>
            <MobileSwitch
              value={reduceMotion}
              onValueChange={setReduceMotion}
              accessibilityLabel="Reduce motion"
            />
          </View>
        </View>
        {showNotifications ? (
          <NotificationDeliverySection value={notifications} onChange={setNotifications} />
        ) : null}
      </View>

      {state !== 'empty' && (
        <>
          <View>
            <Text style={styles.groupHeading}>Remove workspace</Text>
            {confirmVisible ? (
              <View style={styles.panelPadded}>
                <ConfirmContent
                  title="Remove workspace?"
                  message="This removes “quirky” from this phone. The worktree on your Mac is not deleted."
                  confirmLabel="Remove workspace"
                  destructive
                  onConfirm={() => {
                    confirmFiredRef.current = true
                  }}
                  onCancel={() => {
                    setConfirmVisible(false)
                    setRemoveNotice(
                      confirmFiredRef.current ? 'Removed “quirky”.' : 'Kept “quirky”.'
                    )
                    confirmFiredRef.current = false
                  }}
                />
              </View>
            ) : (
              <View style={styles.panelPadded}>
                <Text style={styles.stateRowText}>{removeNotice}</Text>
                <NeedsYouButton
                  label="Remove workspace again"
                  tone="destructive"
                  onPress={() => {
                    setConfirmVisible(true)
                    setRemoveNotice(null)
                  }}
                />
              </View>
            )}
          </View>

          <View>
            <Text style={styles.groupHeading}>Trust approval</Text>
            <SetupHookTrustContent
              prompt={
                state === 'long' ? { ...TRUST_PROMPT, previouslyApproved: true } : TRUST_PROMPT
              }
              busy={false}
              onTrustVersion={() => setTrustOutcome('Preview choice: trust this setup version.')}
              onAlwaysTrust={() => setTrustOutcome('Preview choice: trust all repository hooks.')}
              onDontRun={() => setTrustOutcome('Preview choice: skip setup.')}
            />
            {trustOutcome ? (
              <Text style={styles.outcome} accessibilityLiveRegion="polite">
                {trustOutcome}
              </Text>
            ) : null}
          </View>
        </>
      )}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  root: {
    width: '100%',
    alignSelf: 'stretch',
    backgroundColor: colors.bgBase,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    gap: spacing.xl
  },
  rootNarrow: {
    paddingHorizontal: spacing.md + 2
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  headerCopy: {
    flex: 1,
    minWidth: 0
  },
  title: {
    fontSize: typography.titleSize,
    fontWeight: '700',
    color: colors.textPrimary
  },
  subtitle: {
    fontSize: typography.metaSize,
    color: colors.textMuted,
    marginTop: 2
  },
  banner: {
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.card,
    padding: spacing.md,
    gap: spacing.sm
  },
  bannerText: {
    fontSize: typography.bodySize,
    color: colors.textPrimary,
    lineHeight: 20
  },
  groupHeading: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textMuted,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.xs
  },
  panel: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.card,
    overflow: 'hidden'
  },
  panelPadded: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.card,
    padding: spacing.md + 2,
    gap: spacing.sm
  },
  separator: {
    height: 1,
    backgroundColor: colors.borderSubtle,
    marginHorizontal: spacing.md
  },
  agentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md + 2
  },
  agentRowSelected: {
    backgroundColor: colors.bgRaised
  },
  agentRowPressed: {
    backgroundColor: colors.bgRaised
  },
  rowCopy: {
    flex: 1,
    minWidth: 0
  },
  rowLabel: {
    fontSize: typography.bodySize,
    fontWeight: '500',
    color: colors.textPrimary
  },
  rowDetail: {
    fontSize: typography.bodySize - 2,
    color: colors.textSecondary,
    marginTop: 2
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm + 2,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md + 2
  },
  appearanceControls: {
    paddingHorizontal: spacing.md + 2,
    paddingBottom: spacing.md
  },
  composer: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.card,
    overflow: 'hidden',
    paddingBottom: spacing.sm
  },
  noteInput: {
    fontSize: typography.bodySize,
    color: colors.textPrimary,
    backgroundColor: colors.bgBase,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.input,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    marginHorizontal: spacing.md,
    marginTop: spacing.sm
  },
  stateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xs
  },
  stateRowText: {
    fontSize: typography.bodySize,
    color: colors.textSecondary
  },
  emptyText: {
    fontSize: typography.bodySize,
    color: colors.textSecondary,
    padding: spacing.md
  },
  emptyPanel: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.card,
    padding: spacing.md,
    gap: spacing.sm,
    marginTop: spacing.sm
  },
  outcome: {
    fontSize: typography.metaSize,
    color: colors.textMuted,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.xs
  }
}))
