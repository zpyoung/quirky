import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useFocusEffect } from 'expo-router'
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowLeft, ChevronRight, Plus } from 'lucide-react-native'
import { BOT_INSTRUCTIONS_MAX, BOT_NAME_MAX } from '../../../src/shared/bots/bot-limits'
import { avatarFloorPaneKey } from '../../../src/shared/avatar/avatar-floor-pane-key'
import { structuredAgentSessionPaneKey } from '../../../src/shared/structured-agent-session-projection'
import type { BotChat, BotDraft, BotItemStatus } from '../../../src/shared/bots/bot-types'
import type { BotSummary, BotsListResult } from '../../../src/shared/rpc-contract/bots-params'
import { MobileSegmentedControl } from '../components/MobileSegmentedControl'
import { NeedsYouSections } from '../needs-you/NeedsYouSections'
import { useNeedsYou } from '../needs-you/use-needs-you'
import { useSoftKeyboard } from '../platform/keyboard-occlusion'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import {
  mobileBotCreate,
  mobileBotGet,
  mobileBotHomeChat,
  mobileBotItem,
  mobileBotsList
} from './mobile-bot-operations'
import { MobileBotReopen } from './MobileBotReopen'
import { MobileMercuryMigration } from './MobileMercuryMigration'
import { MobileBotDeliveries } from './MobileBotDeliveries'
import { MobileBotAssignments } from './MobileBotAssignments'
import { MobileMercuryChanges } from './MobileMercuryChanges'
import { MobileMercuryLearning } from './MobileMercuryLearning'
import { MobileMercuryProfile } from './MobileMercuryProfile'

const REFRESH_MS = 15_000
const TABS = [
  { value: 'items', label: 'Items' },
  { value: 'chats', label: 'Chats' }
] as const
const ITEM_STATUS: Record<BotItemStatus, string> = {
  planned: 'Planned',
  working: 'In progress',
  waiting: 'Waiting',
  watching: 'Watching',
  'needs-you': 'Needs you',
  snoozed: 'Snoozed',
  done: 'Done',
  canceled: 'Canceled'
}

type BotPage =
  | { kind: 'list' }
  | { kind: 'create'; draft?: BotDraft }
  | { kind: 'bot'; botId: string; name: string }
  | { kind: 'item'; botId: string; name: string; itemId: string; chatSessionId: string | null }

type Host = { hostId: string; client: RpcClient | null; connected: boolean }

export type BotListViewValue = Pick<BotsListResult, 'allPaused' | 'drafts'> & {
  bots: Pick<BotSummary, 'bot' | 'openItems' | 'needsYou' | 'newestLine'>[]
}

function useBotRead<T>(enabled: boolean, read: () => Promise<T>) {
  const [value, setValue] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  useFocusEffect(
    useCallback(() => {
      if (!enabled) {
        return
      }
      let stale = false
      let reading = false
      const pull = async () => {
        if (reading) {
          return
        }
        reading = true
        try {
          const next = await read()
          if (!stale) {
            setValue(next)
            setError(null)
          }
        } catch (error) {
          if (!stale) {
            setError(error instanceof Error ? error.message : 'Could not read bots.')
          }
        } finally {
          reading = false
        }
      }
      void pull()
      const timer = setInterval(() => void pull(), REFRESH_MS)
      return () => {
        stale = true
        clearInterval(timer)
      }
    }, [enabled, read])
  )
  return { value, error }
}

function BotRow({
  title,
  subtitle,
  onPress
}: {
  title: string
  subtitle: string
  onPress?: () => void
}) {
  const body = (
    <View style={styles.rowText}>
      <Text style={styles.rowTitle}>{title}</Text>
      {subtitle ? <Text style={styles.secondary}>{subtitle}</Text> : null}
    </View>
  )
  return onPress ? (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.row}>
      {body}
      <ChevronRight size={16} color={colors.textMuted} />
    </Pressable>
  ) : (
    <View style={styles.row}>{body}</View>
  )
}

function BotList({ client, connected, select }: Host & { select: (page: BotPage) => void }) {
  const read = useCallback(
    async () => client && mobileBotsList.interpret(await mobileBotsList.request(client, {})),
    [client]
  )
  const { value, error } = useBotRead(connected && client !== null, read)
  return <MobileBotListView value={value} error={error} connected={connected} select={select} />
}

export function MobileBotListView({
  value,
  error,
  connected,
  select
}: {
  value: BotListViewValue | null
  error: string | null
  connected: boolean
  select: (page: Extract<BotPage, { kind: 'bot' | 'create' }>) => void
}) {
  return (
    <>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {value === null && connected && !error ? (
        <ActivityIndicator color={colors.textSecondary} />
      ) : null}
      {value?.bots.length === 0 ? (
        <Text style={styles.secondary}>No bots yet. Tap Add bot to make one.</Text>
      ) : null}
      {value?.bots.map(({ bot, openItems, needsYou, newestLine }) => (
        <BotRow
          key={bot.id}
          title={bot.name}
          subtitle={
            bot.paused || value.allPaused
              ? 'Paused'
              : needsYou > 0
                ? `${needsYou} need you`
                : (newestLine ?? `${openItems} open`)
          }
          onPress={() => select({ kind: 'bot', botId: bot.id, name: bot.name })}
        />
      ))}
      {value?.drafts
        .filter(({ state }) => state === 'pending')
        .map((draft) => (
          <BotRow
            key={draft.id}
            title={draft.name}
            subtitle="Review draft"
            onPress={() => select({ kind: 'create', draft })}
          />
        ))}
    </>
  )
}

function CreateBot({
  client,
  connected,
  draft,
  onCreate
}: Pick<Host, 'client' | 'connected'> & {
  draft?: BotDraft
  onCreate: (id: string, name: string) => void
}) {
  const [name, setName] = useState(draft?.name ?? '')
  const [instructions, setInstructions] = useState(draft?.instructions ?? '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const save = async () => {
    if (
      client === null ||
      !connected ||
      savingRef.current ||
      !name.trim() ||
      !instructions.trim()
    ) {
      return
    }
    savingRef.current = true
    setSaving(true)
    setError(null)
    try {
      const reply = await mobileBotCreate.request(client, {
        name: name.trim(),
        instructions: instructions.trim(),
        channels: draft?.channels ?? ['home'],
        ...(draft ? { draftId: draft.id } : {})
      })
      const { bot } = mobileBotCreate.interpret(reply)
      onCreate(bot.id, bot.name)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not create the bot.')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  const disabled = !connected || saving || !name.trim() || !instructions.trim()
  return (
    <View style={styles.form}>
      <Text style={styles.rowTitle}>Name</Text>
      <TextInput
        accessibilityLabel="Name"
        maxLength={BOT_NAME_MAX}
        editable={!saving}
        style={styles.input}
        value={name}
        onChangeText={setName}
      />
      <Text style={styles.rowTitle}>Instructions</Text>
      <TextInput
        accessibilityLabel="Instructions"
        maxLength={BOT_INSTRUCTIONS_MAX}
        editable={!saving}
        multiline
        style={[styles.input, styles.multiline]}
        value={instructions}
        onChangeText={setInstructions}
      />
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        style={[styles.row, disabled && styles.disabled]}
        onPress={() => void save()}
      >
        <Text style={styles.rowTitle}>Create bot</Text>
      </Pressable>
    </View>
  )
}

function BotDetail({
  hostId,
  client,
  connected,
  botId,
  select
}: Host & {
  botId: string
  select: (page: BotPage) => void
}) {
  const [tab, setTab] = useState<'items' | 'chats'>('items')
  const [chatError, setChatError] = useState<string | null>(null)
  const openSession = useOpenMobileSession()
  const read = useCallback(async () => {
    if (client === null) {
      return null
    }
    return mobileBotGet.interpret(await mobileBotGet.request(client, { botId }))
  }, [botId, client])
  const { value, error } = useBotRead(connected && client !== null, read)
  const openChat = async (chat: BotChat) => {
    if (!client || !connected || !chat.sessionId || !chat.tabId) {
      return
    }
    try {
      setChatError(null)
      const home = mobileBotHomeChat.interpret(await mobileBotHomeChat.request(client, { botId }))
      openSession({
        hostId,
        worktreeId: home.worktreeId,
        name: chat.title,
        paneKey: structuredAgentSessionPaneKey(chat.tabId, chat.sessionId)
      })
    } catch (error) {
      setChatError(error instanceof Error ? error.message : 'Could not open the chat.')
    }
  }
  if (!value) {
    return error ? (
      <Text accessibilityRole="alert" style={styles.error}>
        {error}
      </Text>
    ) : connected ? (
      <ActivityIndicator color={colors.textSecondary} />
    ) : null
  }
  return (
    <>
      <MobileSegmentedControl segments={TABS} selected={tab} onSelect={setTab} fill />
      {value.allPaused || value.bot.paused ? <Text style={styles.secondary}>Paused</Text> : null}
      <MobileMercuryProfile hostId={hostId} client={client} connected={connected} botId={botId} />
      <MobileBotDeliveries
        client={client}
        connected={connected}
        botId={botId}
        paused={value.allPaused || value.bot.paused}
        deliveries={value.deliveries}
        nextWakeAt={value.nextWakeAt}
      />
      <MobileBotAssignments client={client} connected={connected} botId={botId} />
      <MobileMercuryLearning hostId={hostId} client={client} connected={connected} botId={botId} />
      {error || chatError ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {chatError ?? error}
        </Text>
      ) : null}
      {tab === 'items' ? (
        <>
          {value.items.length === 0 ? <Text style={styles.secondary}>No items yet.</Text> : null}
          {value.items.map((item) => (
            <BotRow
              key={item.id}
              title={item.title}
              subtitle={`Item ${item.number} · ${ITEM_STATUS[item.status]}`}
              onPress={() =>
                select({
                  kind: 'item',
                  botId,
                  name: value.bot.name,
                  itemId: item.id,
                  chatSessionId:
                    value.chats.find((chat) => chat.id === item.chatId)?.sessionId ?? null
                })
              }
            />
          ))}
        </>
      ) : (
        <>
          {value.chats.length === 0 ? <Text style={styles.secondary}>No chats yet.</Text> : null}
          {value.chats.map((chat) => (
            <BotRow
              key={chat.id}
              title={chat.title}
              subtitle={
                chat.sessionId === null
                  ? 'Ended'
                  : chat.kind === 'home'
                    ? 'Home chat'
                    : new Date(chat.lastActiveAt).toLocaleString()
              }
              {...(connected && chat.sessionId && chat.tabId
                ? { onPress: () => void openChat(chat) }
                : {})}
            />
          ))}
        </>
      )}
    </>
  )
}

function BotItemDetail({
  hostId,
  client,
  connected,
  itemId,
  chatSessionId
}: Host & {
  itemId: string
  chatSessionId: string | null
}) {
  const openSession = useOpenMobileSession()
  const attention = useNeedsYou([hostId])
  const read = useCallback(async () => {
    if (client === null) {
      return null
    }
    return mobileBotItem.interpret(await mobileBotItem.request(client, { itemId }))
  }, [client, itemId])
  const { value, error } = useBotRead(connected && client !== null, read)
  const paneKey = chatSessionId === null ? null : avatarFloorPaneKey(chatSessionId)
  const matches = ({ item }: (typeof attention.view.held)[number]) =>
    item.source.botItemId === itemId || (paneKey !== null && item.origin?.paneKey === paneKey)
  const view = {
    ...attention.view,
    waiting: attention.view.waiting.filter((row) => row.kind === 'item' && matches(row)),
    held: attention.view.held.filter(matches),
    updates: [],
    banners: []
  }
  return (
    <>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {value === null && connected && !error ? (
        <ActivityIndicator color={colors.textSecondary} />
      ) : null}
      {value ? (
        <>
          <Text style={styles.heading}>{value.item.title}</Text>
          <Text style={styles.secondary}>
            Item {value.item.number} · {ITEM_STATUS[value.item.status]}
          </Text>
          {value.outsider ? (
            <View style={styles.rowText}>
              <Text style={styles.secondary}>Started by {value.outsider.sender} · outsider</Text>
              <Text style={styles.rowTitle} selectable>
                {value.outsider.text}
              </Text>
            </View>
          ) : null}
          {value.item.waitingOn ? (
            <Text style={styles.secondary}>{value.item.waitingOn}</Text>
          ) : null}
        </>
      ) : null}
      <NeedsYouSections
        variant="embedded"
        controller={{ ...attention, view: { ...view, count: view.waiting.length } }}
        onOpenSource={openSession}
      />
      {value?.activity.map((event) =>
        event.settledItemId === undefined ? (
          <BotRow
            key={event.id}
            title={event.text}
            subtitle={new Date(event.at).toLocaleString()}
          />
        ) : (
          <MobileBotReopen
            key={event.id}
            client={client}
            connected={connected}
            itemId={event.settledItemId}
            answer={event.text}
          />
        )
      )}
    </>
  )
}

export function MobileBotsScreen({ footer, ...host }: Host & { footer: ReactNode }) {
  const [page, select] = useState<BotPage>({ kind: 'list' })
  const goBack = () =>
    select(
      page.kind === 'item' ? { kind: 'bot', botId: page.botId, name: page.name } : { kind: 'list' }
    )
  return (
    <MobileBotsScreenView
      heading={
        page.kind === 'list'
          ? undefined
          : page.kind === 'create'
            ? 'New bot'
            : page.kind === 'item'
              ? 'Item'
              : page.name
      }
      connected={host.connected}
      onBack={page.kind === 'list' ? undefined : goBack}
      onAdd={page.kind === 'list' && host.connected ? () => select({ kind: 'create' }) : undefined}
      footer={footer}
    >
      {page.kind === 'list' ? <MobileMercuryMigration {...host} /> : null}
      {page.kind === 'list' ? <BotList {...host} select={select} /> : null}
      {page.kind === 'list' ? <MobileMercuryChanges {...host} /> : null}
      {page.kind === 'create' ? (
        <CreateBot
          {...host}
          {...(page.draft ? { draft: page.draft } : {})}
          onCreate={(botId, name) => select({ kind: 'bot', botId, name })}
        />
      ) : null}
      {page.kind === 'bot' ? (
        <BotDetail key={page.botId} {...host} botId={page.botId} select={select} />
      ) : null}
      {page.kind === 'item' ? (
        <BotItemDetail
          key={page.itemId}
          {...host}
          itemId={page.itemId}
          chatSessionId={page.chatSessionId}
        />
      ) : null}
    </MobileBotsScreenView>
  )
}

export function MobileBotsScreenView({
  heading = 'Bots',
  connected,
  onBack,
  onAdd,
  footer,
  children
}: {
  heading?: string | undefined
  connected: boolean
  onBack?: (() => void) | undefined
  onAdd?: (() => void) | undefined
  footer?: ReactNode
  children: ReactNode
}) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const keyboard = useSoftKeyboard()
  return (
    <View style={[styles.screen, { paddingTop: insets.top + spacing.sm }]}>
      <View style={styles.header}>
        {onBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={styles.icon}
            onPress={onBack}
          >
            <ArrowLeft size={20} color={colors.textPrimary} />
          </Pressable>
        ) : null}
        <Text style={styles.heading} numberOfLines={1}>
          {heading}
        </Text>
        {onAdd ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add bot"
            style={styles.icon}
            onPress={onAdd}
          >
            <Plus size={20} color={colors.textPrimary} />
          </Pressable>
        ) : null}
      </View>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {!connected ? (
          <Text style={styles.secondary}>Connect to the bot’s Mac to refresh.</Text>
        ) : null}
        {children}
      </ScrollView>
      {keyboard.visible ? null : footer}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg
  },
  heading: {
    flexShrink: 1,
    fontSize: typography.titleSize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  icon: { padding: spacing.sm, marginLeft: spacing.xs },
  content: { padding: spacing.lg, gap: spacing.sm },
  row: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.sm,
    backgroundColor: colors.bgPanel,
    borderColor: colors.borderSubtle,
    borderRadius: radii.button,
    borderWidth: 1,
    padding: spacing.md
  },
  rowText: { flex: 1, gap: spacing.xs },
  rowTitle: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textPrimary },
  secondary: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { fontSize: typography.metaSize, color: colors.statusRed },
  form: { gap: spacing.sm },
  input: {
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.button,
    backgroundColor: colors.bgPanel,
    color: colors.textPrimary,
    fontSize: typography.bodySize
  },
  multiline: { minHeight: 120, textAlignVertical: 'top' },
  disabled: { opacity: 0.5 }
}))
