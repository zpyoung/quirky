import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { GitReviewBehaviorParams } from '../../../src/shared/rpc-contract/review-behavior-params'
import { REVIEW_BEHAVIOR_RUNTIME_CAPABILITY } from '../../../src/shared/source-control-runtime-capabilities'
import {
  hostNodes,
  press,
  pressableWithText,
  textIn
} from '../session/mobile-native-chat-message-row.test-fixture'
import type { ReviewScreenState } from '../session/mobile-diff-review-screen-model'
import { mountTree } from '../test-support/mounted-react'
import type { RpcClient } from '../transport/rpc-client'
import { WorkspaceServerContext } from '../transport/workspace-server-context'
import { MobileDiffReviewBehavior } from './MobileDiffReviewBehavior'

const sheet = vi.hoisted(() => ({ opened: [] as Record<string, unknown>[] }))
vi.mock('../mobile-web-shell/LazyMobileHostToolSheet', () => ({
  LazyMobileHostToolSheet: ({ dismiss: _dismiss, ...props }: Record<string, unknown>) => {
    sheet.opened.push(props)
    return null
  }
}))

const BASE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const PUSHED = 'c'.repeat(40)
const version = { generation: 'g', complete: true, capturedAt: 0 }
const READY = {
  state: 'ready',
  summary: '1 behavioral change.\n1. Retry limit changed: load in src/client.ts.',
  review: {
    basis: 'pinned-trees',
    before: version,
    after: version,
    partial: false,
    changes: [],
    omitted: 1,
    notCompared: 0
  }
}
const PLACE = { projectKey: 'project:app', resourceId: `context:${'a'.repeat(32)}` }
const EXPLORE = 'Show in System Explorer'
const IDLE = { state: 'idle' }

const branchAt = (headOid: string): ReviewScreenState => ({
  kind: 'ready',
  status: {
    entries: [],
    conflictOperation: 'unknown',
    branch: undefined,
    head: undefined,
    upstreamStatus: undefined
  },
  branchCompare: {
    summary: {
      baseRef: 'origin/main',
      baseOid: BASE,
      compareRef: 'feature',
      headOid,
      mergeBase: BASE,
      changedFiles: 1,
      commitsAhead: 1,
      status: 'ready',
      errorMessage: undefined
    },
    entries: []
  },
  comments: [],
  reviewState: { version: 1, files: {} }
})

type Answer = (params: GitReviewBehaviorParams) => {
  behavior: Record<string, unknown>
  head?: string
  moved?: boolean
}

async function draw(
  answer: Answer,
  screen = branchAt(HEAD),
  capable = true,
  desktopCapabilities?: readonly string[]
) {
  const sendRequest = vi.fn(async (_method: string, params: GitReviewBehaviorParams) => {
    const { behavior, moved = false, head = HEAD } = answer(params)
    return {
      id: '1',
      ok: true,
      result: {
        version: 1,
        pinned: {
          provider: 'git',
          repoId: 'repo',
          workspaceId: 'wt',
          mode: params.comparison.mode,
          base: { commit: BASE, tree: BASE },
          head: { commit: head, tree: head }
        },
        moved,
        behavior
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader calls only sendRequest; the rest of RpcClient is connection lifecycle it never touches.
  const client = { sendRequest } as unknown as RpcClient
  const element = (screenState: ReviewScreenState) =>
    createElement(
      WorkspaceServerContext.Provider,
      { value: desktopCapabilities && { client, state: 'connected', desktopCapabilities } },
      createElement(MobileDiffReviewBehavior, {
        hostId: 'mac',
        client,
        hostCapabilities: capable ? [REVIEW_BEHAVIOR_RUNTIME_CAPABILITY] : [],
        worktreeId: 'wt',
        screenState
      })
    )
  const renderer = mountTree(element(screen))
  await act(async () => {})
  return {
    asked: () => sendRequest.mock.calls,
    pressText: async (label: string) => {
      press(pressableWithText(renderer.root, label))
      await act(async () => {})
    },
    words: () => textIn(renderer.root).filter((text) => text !== ''),
    press: async () => {
      press(hostNodes(renderer.root, 'Pressable')[0]!)
      await act(async () => {})
    },
    show: async (next: ReviewScreenState) => {
      act(() => renderer.update(element(next)))
      await act(async () => {})
    }
  }
}

it('compares the branch under review once the reader asks', async () => {
  const phone = await draw(({ start }) => ({ behavior: start ? READY : IDLE }))
  expect(phone.words()).toEqual(['Check behavior'])

  await phone.press()

  expect(phone.asked().map(([method, params]) => [method, params])).toEqual(
    [false, true].map((start) => [
      'git.reviewBehavior',
      {
        member: { workspaceId: 'wt' },
        provider: 'git',
        comparison: { mode: 'merge-base', base: BASE, head: HEAD },
        refs: { base: 'origin/main', head: 'feature' },
        start,
        retry: false
      }
    ])
  )
  expect(phone.words()).toEqual(['1 behavioral change', READY.summary])
})

it('warns when the branch moved, and never shows the last answer for a new head', async () => {
  // It keeps answering about the first head, whatever it is asked.
  const phone = await draw(() => ({ behavior: READY, head: HEAD, moved: true }))
  expect(phone.words()).toEqual([
    '1 behavioral change',
    'The branch has changed since. This is about the versions in this diff.'
  ])

  await phone.show(branchAt(PUSHED))

  expect(phone.asked()).toHaveLength(2)
  expect(phone.words()).toEqual([])
})

it('asks nothing of an older host, or about uncommitted files alone', async () => {
  const older = await draw(() => ({ behavior: READY }), branchAt(HEAD), false)
  expect(older.asked()).toHaveLength(0)
  const uncommitted = branchAt(HEAD)
  const phone = await draw(() => ({ behavior: READY }), {
    ...uncommitted,
    ...(uncommitted.kind === 'ready' ? { branchCompare: null } : {})
  })
  expect(phone.asked()).toHaveLength(0)
  expect(phone.words()).toEqual([])
})

it('asks a server only through a desktop that relays the question', async () => {
  const older = await draw(() => ({ behavior: READY }), branchAt(HEAD), true, [])
  expect(older.asked()).toHaveLength(0)
  expect(older.words()).toEqual([])
  const relays = [REVIEW_BEHAVIOR_RUNTIME_CAPABILITY]
  const current = await draw(() => ({ behavior: READY }), branchAt(HEAD), true, relays)
  expect(current.asked()).toHaveLength(1)
  expect(current.words()).toEqual(['1 behavioral change'])
})

it('leads from an open summary to the paths behind it, on the host that compared', async () => {
  const phone = await draw(() => ({ behavior: { ...READY, explorer: PLACE } }))
  expect(phone.words()).not.toContain(EXPLORE)
  await phone.press()
  expect(sheet.opened).toEqual([])
  await phone.pressText(EXPLORE)
  expect(sheet.opened.at(-1)).toEqual({
    hostId: 'mac',
    tool: 'plugins',
    panel: {
      pluginKey: 'quirky.code-intelligence',
      panelId: 'explorer',
      slotId: 'explorer-workspace',
      ...PLACE
    }
  })
  // The review underneath stays as it was.
  expect(phone.words()).toContain(READY.summary)
})

it('offers no paths the paired host cannot show', async () => {
  const older = await draw(() => ({ behavior: READY }))
  await older.press()
  expect(older.words()).toEqual(['1 behavioral change', READY.summary])

  const relays = [REVIEW_BEHAVIOR_RUNTIME_CAPABILITY]
  const relayed = await draw(
    () => ({ behavior: { ...READY, explorer: PLACE } }),
    branchAt(HEAD),
    true,
    relays
  )
  await relayed.press()
  expect(relayed.words()).toEqual(['1 behavioral change', READY.summary])
})
