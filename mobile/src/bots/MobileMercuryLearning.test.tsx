import { createElement } from 'react'
import { act, type ReactTestInstance } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import {
  MERCURY_LEARNING_CAPABILITY,
  MERCURY_LEARNING_FEATURE_VALUES,
  MERCURY_LEARNING_PHONE_CAPABILITY
} from '../../../src/shared/mercury-learning'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { recordBotsCapability } from './bot-hosts'
import { MobileMercuryLearning } from './MobileMercuryLearning'

// the bots list carries whole bot definitions; the history panel reads only names and engines
vi.mock('./mobile-bot-operations', () => {
  const passThrough = (method: string) => ({
    request: (client: RpcClient, params: unknown) => client.sendRequest(method, params),
    interpret: (response: { result: unknown }) => response.result
  })
  return {
    mobileBotsList: passThrough('bots.list'),
    mobileMercuryProfilesList: passThrough('mercuryProfiles.list')
  }
})

const summary = (id: string, status: string) => ({
  id,
  revision: `${id}-rev`,
  status,
  skills: ['deploy'],
  stale: false,
  origin: 'agent_authored',
  sessionId: null
})

const profile = (profileKey: string, botId: string | null, engine: string) => ({
  profileKey,
  role: botId ? 'bot' : 'avatar',
  botId,
  engine,
  paused: false,
  readiness: { state: 'ready' }
})

const REPLIES: Record<string, unknown> = {
  'mercuryLearning.status': {
    features: Object.fromEntries(
      MERCURY_LEARNING_FEATURE_VALUES.map((feature) => [feature, { available: true }])
    )
  },
  'mercuryLearning.notesList': {
    revision: 4,
    entries: [{ id: 'sha256:a', text: 'Prefers tabs', origin: 'agent' }]
  },
  'mercuryLearning.noteCorrect': {
    revision: 5,
    entry: { id: 'sha256:b', text: 'Prefers spaces', origin: 'host' }
  },
  'mercuryLearning.skillReviews': { reviews: [summary('review-1', 'approved')] },
  'mercuryLearning.skillHistory': {
    name: 'deploy',
    current: 2,
    revisions: [
      { revision: 1, action: 'create', origin: 'agent' },
      { revision: 2, action: 'patch', origin: 'agent' }
    ]
  },
  'mercuryLearning.skillRestore': summary('review-2', 'pending'),
  'mercuryLearning.skillShare': summary('review-3', 'pending'),
  'mercuryProfiles.list': {
    profiles: [
      profile('3f9c1a7e5b2d4c6e8a0f1b3d', null, 'claude'),
      profile('7a2e4c6b8d0f1a3c5e7b9d1f', 'bot-1', 'mercury'),
      profile('c4e6a8b0d2f4a6c8e0b2d4f6', 'bot-2', 'mercury')
    ]
  },
  'bots.list': {
    bots: [{ bot: { id: 'bot-1', name: 'Planner' } }, { bot: { id: 'bot-2', name: 'Helper' } }]
  }
}

async function render(
  hostId: string,
  capabilities: string[],
  answers: Record<string, RpcResponse> = {}
) {
  recordBotsCapability(hostId, capabilities)
  const client = rpcTestClient((method) => answers[method] ?? rpcOk(REPLIES[method]))
  const renderer = await mountTreeAsync(
    createElement(MobileMercuryLearning, { hostId, client, connected: true, botId: 'bot-1' })
  )
  return { sendRequest: client.sendRequest, root: () => renderer.root }
}

// the mocked react-native renders host components as plain strings
const isType = (node: { type: unknown }, type: string): boolean => node.type === type

const buttons = (root: ReactTestInstance) =>
  root
    .findAll((node) => isType(node, 'Pressable'))
    .map((node) => String(node.props.accessibilityLabel))

async function press(root: ReactTestInstance, label: string) {
  const button = root.find(
    (node) => isType(node, 'Pressable') && node.props.accessibilityLabel === label
  )
  await act(async () => {
    button.props.onPress()
  })
}

const texts = (root: ReactTestInstance) =>
  root.findAll((node) => isType(node, 'Text')).map((node) => node.props.children)

const calls = (sendRequest: ReturnType<typeof rpcTestClient>['sendRequest'], method: string) =>
  sendRequest.mock.calls.filter(([called]) => called === method).map(([, params]) => params)

describe('MobileMercuryLearning on a paired phone', () => {
  it('shows an older host’s phone no correction or skill history, and says where export lives', async () => {
    const { root, sendRequest } = await render('older-host', [MERCURY_LEARNING_CAPABILITY])

    expect(buttons(root())).toContain('Forget…')
    expect(buttons(root())).not.toContain('Correct')
    expect(buttons(root())).not.toContain('History')
    expect(texts(root())).toContain('Export memory from Quirky on your computer.')
    expect(calls(sendRequest, 'mercuryLearning.notesExport')).toEqual([])
  })

  it('corrects a note against the revision it read', async () => {
    const { root, sendRequest } = await render('phone-host', [
      MERCURY_LEARNING_CAPABILITY,
      MERCURY_LEARNING_PHONE_CAPABILITY
    ])

    await press(root(), 'Correct')
    const input = root().find((node) => isType(node, 'TextInput'))
    await act(async () => {
      input.props.onChangeText('Prefers spaces')
    })
    await press(root(), 'Save correction')

    expect(calls(sendRequest, 'mercuryLearning.noteCorrect')).toEqual([
      {
        target: { role: 'bot', botId: 'bot-1' },
        scope: { target: 'user' },
        entryId: 'sha256:a',
        expectedRevision: 4,
        text: 'Prefers spaces'
      }
    ])
  })

  it.each(['Approve', 'Reject'])(
    'shows why Mercury refused to %s a skill review',
    async (label) => {
      const refusal = 'That skill is protected. Unprotect it in Mercury before changing it.'
      const pending = summary('review-4', 'pending')
      const { root } = await render('refusing-host', [MERCURY_LEARNING_CAPABILITY], {
        'mercuryLearning.skillReviews': rpcOk({ reviews: [pending] }),
        'mercuryLearning.skillReview': rpcOk({ ...pending, changes: [] }),
        'mercuryLearning.skillDecide': rpcFail(refusal, 'mercury_learning_protected')
      })

      await press(root(), label)

      expect(texts(root())).toContain(refusal)
    }
  )

  it('restores and shares an approved skill only as new reviews, at the revision shown', async () => {
    const { root, sendRequest } = await render('share-host', [
      MERCURY_LEARNING_CAPABILITY,
      MERCURY_LEARNING_PHONE_CAPABILITY
    ])

    await press(root(), 'History')
    // the avatar runs on Claude here and the bot itself is the source, so only Helper is offered
    expect(buttons(root()).filter((label) => label.startsWith('Share into'))).toEqual([
      'Share into Helper'
    ])
    await press(root(), 'Restore')
    expect(calls(sendRequest, 'mercuryLearning.skillRestore')).toEqual([
      { target: { role: 'bot', botId: 'bot-1' }, name: 'deploy', revision: 1 }
    ])

    await press(root(), 'History')
    await press(root(), 'Share into Helper')
    expect(calls(sendRequest, 'mercuryLearning.skillShare')).toEqual([
      {
        source: { role: 'bot', botId: 'bot-1' },
        destination: { role: 'bot', botId: 'bot-2' },
        name: 'deploy',
        revision: 2
      }
    ])
    expect(texts(root())).toContain(
      'Shared into Helper as a new review. It stays off there until you approve it.'
    )
    expect(calls(sendRequest, 'mercuryLearning.skillDecide')).toEqual([])
    expect(calls(sendRequest, 'mercuryLearning.notesExport')).toEqual([])
  })
})
