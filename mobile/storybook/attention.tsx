import { useState, type ComponentProps } from 'react'
import { ScrollView } from 'react-native'
import type { NeedsYouItem } from '../../src/shared/needs-you/needs-you-types'
import { AvatarRulesScreen } from '../src/avatar/AvatarRulesScreen'
import { AvatarScreenView } from '../src/avatar/AvatarScreen'
import { MobileBotListView, MobileBotsScreenView } from '../src/bots/MobileBotsScreen'
import { NeedsYouSections } from '../src/needs-you/NeedsYouSections'
import type { NeedsYouItemRow } from '../src/needs-you/needs-you-view'
import type { NeedsYouController } from '../src/needs-you/use-needs-you'
import {
  attentionView,
  avatarState,
  emptyBots,
  now,
  releaseBots,
  releaseDecision,
  releaseUpdate,
  rulesClient
} from './agent-fixtures'

const ignoreNavigation = () => {}
const emptySlot = () => null
const noHolds = { holds: [] }

function useAttentionController(state: string): NeedsYouController {
  const [items, setItems] = useState<readonly NeedsYouItem[]>(() => {
    if (state === 'waiting' || state === 'avatar-waiting') {
      return [releaseDecision]
    }
    return state === 'recent' ? [releaseUpdate] : []
  })
  const settle = async (row: NeedsYouItemRow) => {
    setItems((current) => current.filter(({ id }) => id !== row.item.id))
    return { kind: 'done' as const, item: { ...row.item, state: 'settled' as const } }
  }
  return {
    view: attentionView(items, state !== 'unavailable'),
    now,
    answer: settle,
    cancel: settle,
    clearUpdates: async (target) => {
      setItems((current) =>
        current.filter((item) =>
          target === 'all' ? item.group !== 'update' : item.id !== target.item.id
        )
      )
      return null
    },
    answerOlderAsk: async () => ({ kind: 'failed', message: 'This fixture has no older asks.' })
  }
}

function Rules({ state, onBack }: { state: string; onBack: () => void }) {
  const [client] = useState(() => (state === 'rules-unavailable' ? null : rulesClient(state)))
  return (
    <AvatarRulesScreen
      client={client}
      connState={client ? 'connected' : 'disconnected'}
      onBack={onBack}
    />
  )
}

function AttentionScene({ state }: { state: string }) {
  const controller = useAttentionController(state)
  const [rules, showRules] = useState(state.startsWith('rules-'))

  if (rules) {
    return (
      <Rules
        state={state.startsWith('rules-') ? state : 'rules-populated'}
        onBack={() => showRules(false)}
      />
    )
  }

  if (state.startsWith('avatar-') || state.startsWith('rules-')) {
    const availability =
      state === 'avatar-loading' ? 'loading' : state === 'avatar-unavailable' ? 'absent' : 'ready'
    const items = controller.view.waiting.flatMap((row) => (row.kind === 'item' ? [row.item] : []))
    const avatar = {
      availability,
      state: availability === 'ready' ? avatarState(state === 'avatar-disabled', items) : null,
      thread: null
    } satisfies ComponentProps<typeof AvatarScreenView>['avatar']
    return (
      <AvatarScreenView
        avatar={avatar}
        connState="connected"
        holdQueue={noHolds}
        needsYouList={controller}
        onOpenRules={() => showRules(true)}
        onOpenHref={ignoreNavigation}
        renderChat={emptySlot}
        renderHolds={emptySlot}
      />
    )
  }

  if (state.startsWith('bots-')) {
    const connected = state !== 'bots-unavailable'
    const value =
      state === 'bots-populated' ? releaseBots : state === 'bots-empty' ? emptyBots : null
    return (
      <MobileBotsScreenView connected={connected} onAdd={connected ? ignoreNavigation : undefined}>
        <MobileBotListView
          connected={connected}
          value={value}
          error={null}
          select={ignoreNavigation}
        />
      </MobileBotsScreenView>
    )
  }

  return (
    <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
      <NeedsYouSections controller={controller} variant="tab" onOpenSource={ignoreNavigation} />
    </ScrollView>
  )
}

export default function Attention({ state }: { state: string }) {
  return <AttentionScene key={state} state={state} />
}
