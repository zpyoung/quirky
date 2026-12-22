// @vitest-environment happy-dom

import type { ComponentProps } from 'react'
import { describe, expect, it } from 'vitest'
import type * as Declared from '../../../../packages/plugin-sdk/chat-view'
import * as kit from './chat-view-kit'

type Kit = typeof kit
type Contract = typeof Declared

/** True only when each side is assignable to the other; `false` fails the typecheck below. */
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
/** Optional members pass assignability either way, so their names are compared too. */
type SameMembers<A, B> = Mutual<A, B> extends true ? Mutual<keyof A, keyof B> : false

type ComponentName =
  | 'ChatHeader'
  | 'ChatTimeline'
  | 'ChatTimelineItem'
  | 'ChatComposer'
  | 'ChatRequestCard'
  | 'ChatSubagentList'
type ValueName = Exclude<keyof Contract, ComponentName>

/** The typecheck is the proof: a name or type that drifts leaves this unassignable. */
const matches: {
  names: Mutual<keyof Kit, keyof Contract>
  values: { [Name in ValueName]: Mutual<Kit[Name], Contract[Name]> }
  results: {
    useChatItems: SameMembers<ReturnType<Kit['useChatItems']>, ReturnType<Contract['useChatItems']>>
    useChatTurn: SameMembers<ReturnType<Kit['useChatTurn']>, ReturnType<Contract['useChatTurn']>>
    useChatSend: SameMembers<ReturnType<Kit['useChatSend']>, ReturnType<Contract['useChatSend']>>
    useChatRequests: SameMembers<
      ReturnType<Kit['useChatRequests']>,
      ReturnType<Contract['useChatRequests']>
    >
    useChatOptions: SameMembers<
      ReturnType<Kit['useChatOptions']>,
      ReturnType<Contract['useChatOptions']>
    >
    useChatSubagents: SameMembers<
      ReturnType<Kit['useChatSubagents']>,
      ReturnType<Contract['useChatSubagents']>
    >
  }
  components: {
    [Name in ComponentName]: SameMembers<ComponentProps<Kit[Name]>, ComponentProps<Contract[Name]>>
  }
  usable: (real: Kit) => Contract
} = {
  names: true,
  values: {
    CHAT_VIEW_KIT_MAJOR: true,
    useChatItems: true,
    useChatTurn: true,
    useChatSend: true,
    useChatRequests: true,
    useChatOptions: true,
    useChatSubagents: true,
    useAgentData: true
  },
  results: {
    useChatItems: true,
    useChatTurn: true,
    useChatSend: true,
    useChatRequests: true,
    useChatOptions: true,
    useChatSubagents: true
  },
  components: {
    ChatHeader: true,
    ChatTimeline: true,
    ChatTimelineItem: true,
    ChatComposer: true,
    ChatRequestCard: true,
    ChatSubagentList: true
  },
  usable: (real) => real
}

describe('the chat view kit’s contract', () => {
  it('exports exactly the values the types declare', () => {
    const declared = [...Object.keys(matches.values), ...Object.keys(matches.components)]

    expect(Object.keys(kit).sort()).toEqual(declared.sort())
    expect(kit.CHAT_VIEW_KIT_MAJOR).toBe(1)
  })

  it('refuses a hook called outside a view', async () => {
    const { renderHook } = await import('@testing-library/react')
    const hooks: (() => unknown)[] = [
      () => kit.useChatItems(),
      () => kit.useChatTurn(),
      () => kit.useChatSend(),
      () => kit.useChatRequests(),
      () => kit.useChatOptions(),
      () => kit.useChatSubagents(),
      () => kit.useAgentData()
    ]
    for (const hook of hooks) {
      expect(() => renderHook(hook)).toThrow('chat_view_kit_outside_view')
    }
  })
})
