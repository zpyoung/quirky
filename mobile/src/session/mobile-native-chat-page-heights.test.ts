import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import {
  MobileNativeChatPageHeights,
  mobileNativeChatRowStateWithUnread
} from './mobile-native-chat-page-heights'
import type { MobileNativeChatTurnRow } from './use-mobile-native-chat-turn-disclosure'

it('retires replaced source payloads without changing spacers or sweeping same-key content updates', () => {
  const cache = new MobileNativeChatPageHeights()
  const row = (id: string): NativeChatMessage => ({
    id,
    role: 'user',
    blocks: [],
    source: 'transcript',
    timestamp: 1
  })
  const keyOf = (m: NativeChatMessage) => m.id
  const state: MobileNativeChatTurnRow = {
    turnStatus: null,
    activeTurnIsWorking: false,
    trailingRun: false,
    mayStillGrow: false,
    reasoningExpanded: false,
    onToggleReasoning: () => {},
    onToggleSubagentGroup: () => {},
    reasoningIsLive: false,
    userMessageOpen: false,
    onToggleUserMessage: () => {}
  }
  cache.remember('head', 80, row('head'), state, 'layout')
  cache.remember('retired', 20, row('retired'), state, 'layout')
  const before = ['head', 'retired', 'unknown']
  const source = cache.sourceKeys(['head', 'replacement', 'unknown'].map(row), keyOf, before)
  expect(source.changed).toBe(true)
  const slack = cache.px('retired')!
  const geometry = cache.spacers(source.keys, [0, 0], [0, 1], slack)
  cache.retain(source.keys)
  expect(cache.px('retired')).toBeUndefined()
  expect(cache.spacers(source.keys, [0, 0], [0, 1], slack)).toEqual(geometry)
  expect(cache.sourceKeys(source.keys.map(row), keyOf, source.keys).changed).toBe(false)
})

it('measures a row again when a time stamp starts drawing above it, as an older page arrives', () => {
  const cache = new MobileNativeChatPageHeights()
  const row: NativeChatMessage = {
    id: 'u2',
    role: 'user',
    blocks: [],
    source: 'transcript',
    timestamp: 1
  }
  const state: MobileNativeChatTurnRow = {
    turnStatus: null,
    activeTurnIsWorking: false,
    trailingRun: false,
    mayStillGrow: false,
    reasoningExpanded: false,
    onToggleReasoning: () => {},
    onToggleSubagentGroup: () => {},
    reasoningIsLive: false,
    userMessageOpen: false,
    onToggleUserMessage: () => {}
  }
  const stamped = { ...state, stampAt: 1_000, stampShowsDate: true }
  cache.remember('u2', 60, row, stamped, 'layout')
  expect(cache.valid('u2', row, { ...stamped }, 'layout')).toBe(true)
  expect(cache.valid('u2', row, { ...stamped, stampShowsDate: false }, 'layout')).toBe(false)
  expect(cache.valid('u2', row, state, 'layout')).toBe(false)
})

it('measures a row again when the unread line starts or stops drawing above it', () => {
  const cache = new MobileNativeChatPageHeights()
  const row: NativeChatMessage = {
    id: 'a2',
    role: 'assistant',
    blocks: [],
    source: 'transcript',
    timestamp: 1
  }
  const state: MobileNativeChatTurnRow = {
    turnStatus: null,
    activeTurnIsWorking: false,
    trailingRun: false,
    mayStillGrow: false,
    reasoningExpanded: false,
    onToggleReasoning: () => {},
    onToggleSubagentGroup: () => {},
    reasoningIsLive: false,
    userMessageOpen: false,
    onToggleUserMessage: () => {}
  }
  const rowState = () => state
  cache.remember('a2', 60, row, mobileNativeChatRowStateWithUnread(rowState, null)(0, row), 'l')
  const unreadOnRow = mobileNativeChatRowStateWithUnread(rowState, 'a2')
  expect(cache.valid('a2', row, unreadOnRow(0, row), 'l')).toBe(false)
  const unreadElsewhere = mobileNativeChatRowStateWithUnread(rowState, 'a3')
  expect(cache.valid('a2', row, unreadElsewhere(0, row), 'l')).toBe(true)
  cache.remember('a2', 90, row, unreadOnRow(0, row), 'l')
  expect(cache.valid('a2', row, unreadElsewhere(0, row), 'l')).toBe(false)
})
