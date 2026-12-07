import { useSyncExternalStore } from 'react'
import { parseScreenContextEnvelope } from '../../../src/shared/avatar/avatar-envelopes'
import type { ScreenContext } from '../../../src/shared/avatar/avatar-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import { isTextBlock, type NativeChatMessage } from '../../../src/shared/native-chat-types'

/** A screen of the phone you were last on, as the root layout saw its route. */
export type MobileScreenVisit = {
  pathname: string
  hostId: string | null
  worktreeId: string | null
  executionHost: string | null
  name: string | null
}

const PAGE_LABELS: Readonly<Record<string, string>> = {
  session: 'Session',
  workstream: 'Workstream',
  'workstream-docs': 'Workstream docs',
  files: 'Files',
  review: 'Changes',
  pr: 'Pull request',
  'source-control': 'Source control',
  history: 'History',
  'agent-history': 'Agent history',
  tasks: 'Tasks',
  accounts: 'Accounts'
}

let lastVisit: MobileScreenVisit | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Remembers the host screen you are on, so the Avatar tab can send it with your next message.
 * Screens outside a host (home, settings, the avatar itself) never replace it.
 */
export function recordMobileScreenVisit(visit: MobileScreenVisit): void {
  if (!visit.pathname.startsWith('/h/')) {
    return
  }
  lastVisit = visit
  for (const listener of listeners) {
    listener()
  }
}

export function useLastMobileScreenVisit(): MobileScreenVisit | null {
  return useSyncExternalStore(subscribe, () => lastVisit)
}

function visitLabel(visit: MobileScreenVisit): string {
  if (visit.name) {
    return visit.name
  }
  const page = visit.pathname.split('/')[3]
  return (page && PAGE_LABELS[page]) ?? 'Host'
}

/**
 * The context a visit gives the avatar running on `avatarHostId`. Ids from another paired host
 * mean nothing to that avatar, so only the label is kept for them.
 */
export function mobileScreenContext(visit: MobileScreenVisit, avatarHostId: string): ScreenContext {
  const onAvatarHost = visit.hostId === avatarHostId
  return {
    windowId: 'mobile',
    label: visitLabel(visit),
    view: visit.pathname,
    worktreeId: onAvatarHost ? visit.worktreeId : null,
    hostId: onAvatarHost ? (visit.executionHost ?? LOCAL_EXECUTION_HOST_ID) : null,
    tab: null,
    file: null
  }
}

/**
 * Splits a leading screen-context envelope off your own message so the transcript shows it as a
 * chip; any other message comes back as the same object.
 */
export function splitUserScreenContext(message: NativeChatMessage): {
  message: NativeChatMessage
  context: ScreenContext | null
} {
  const first = message.blocks[0]
  if (message.role !== 'user' || first === undefined || !isTextBlock(first)) {
    return { message, context: null }
  }
  const { ctx, rest } = parseScreenContextEnvelope(first.text)
  if (ctx === null) {
    return { message, context: null }
  }
  return {
    message: { ...message, blocks: [{ ...first, text: rest }, ...message.blocks.slice(1)] },
    context: ctx
  }
}
