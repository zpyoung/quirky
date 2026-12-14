import { MERCURY_LEARNING_FEATURE_VALUES } from '../../src/shared/mercury-learning'
import type { RpcClient } from '../src/transport/rpc-client'
import type { RpcResponse } from '../src/transport/types'

type Note = { id: string; text: string; origin: 'agent' | 'host' }
type Review = {
  id: string
  revision: string
  status: 'pending' | 'approved'
  skills: string[]
  stale: boolean
  origin: string
  sessionId: string | null
  changes: {
    name: string
    files: { path: string; after: string | null; executable: boolean }[]
    requestedTools: string[]
  }[]
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

function bot(id: string, name: string) {
  return {
    id,
    name,
    instructions: 'Render check bot.',
    channels: [],
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null
  }
}

function review(id: string, origin: string, after: string): Review {
  return {
    id,
    revision: `${id}-rev`,
    status: 'pending',
    skills: ['deploy'],
    stale: false,
    origin,
    sessionId: null,
    changes: [
      {
        name: 'deploy',
        files: [{ path: 'SKILL.md', after, executable: false }],
        requestedTools: []
      }
    ]
  }
}

/**
 * A host with two Mercury bots, Planner and Helper, answering the calls the learning panel makes.
 * Its data is fixed and holds nothing private; it never exports notes, since the phone can't ask.
 */
export function createMercuryLearningRenderHost(onChange: () => void): RpcClient {
  const notes: Record<string, { revision: number; entries: Note[] }> = {
    'bot-1': { revision: 4, entries: [{ id: 'sha256:a', text: 'Prefers tabs', origin: 'agent' }] },
    'bot-2': { revision: 1, entries: [] }
  }
  const reviews: Record<string, Review[]> = {
    'bot-1': [
      { ...review('review-1', 'agent_authored', 'Deploy with the checklist.'), status: 'approved' }
    ],
    'bot-2': []
  }
  const botOf = (params: unknown): string => {
    const botId = field(field(params, 'target'), 'botId')
    return typeof botId === 'string' ? botId : 'bot-1'
  }
  const answer = (method: string, params: unknown): unknown => {
    switch (method) {
      case 'mercuryLearning.status':
        return {
          features: Object.fromEntries(
            MERCURY_LEARNING_FEATURE_VALUES.map((feature) => [feature, { available: true }])
          )
        }
      case 'mercuryLearning.notesList':
        return notes[botOf(params)]
      case 'mercuryLearning.noteCorrect': {
        const own = notes[botOf(params)]
        const entryId = field(params, 'entryId')
        const text = String(field(params, 'text'))
        own.revision += 1
        own.entries = own.entries.map((entry) =>
          entry.id === entryId ? { id: 'sha256:b', text, origin: 'host' } : entry
        )
        return { revision: own.revision, entry: own.entries[0] }
      }
      case 'mercuryLearning.skillReviews':
        return { reviews: reviews[botOf(params)] }
      case 'mercuryLearning.skillReview': {
        const proposalId = field(params, 'proposalId')
        return reviews[botOf(params)].find((entry) => entry.id === proposalId)
      }
      case 'mercuryLearning.skillHistory':
        return {
          name: 'deploy',
          current: 2,
          origin: 'agent',
          revisions: [
            { revision: 1, action: 'create', origin: 'agent' },
            { revision: 2, action: 'patch', origin: 'agent' }
          ]
        }
      case 'mercuryLearning.skillRestore': {
        const restored = review('review-2', 'operator', 'Deploy with the earlier checklist.')
        reviews['bot-1'] = [...reviews['bot-1'], restored]
        return restored
      }
      case 'mercuryLearning.skillShare': {
        const shared = review('review-3', 'imported', 'Deploy with the checklist.')
        reviews['bot-2'] = [shared]
        onChange()
        return shared
      }
      case 'mercuryProfiles.list':
        return {
          profiles: [
            {
              // as every host that serves this list sends it: the profile's store key
              profileKey: '3f9c1a7e5b2d4c6e8a0f1b3d',
              role: 'avatar',
              botId: null,
              engine: 'claude',
              paused: false,
              readiness: { state: 'ready' }
            },
            {
              profileKey: '7a2e4c6b8d0f1a3c5e7b9d1f',
              role: 'bot',
              botId: 'bot-1',
              engine: 'mercury',
              paused: false,
              readiness: { state: 'ready' }
            },
            {
              profileKey: 'c4e6a8b0d2f4a6c8e0b2d4f6',
              role: 'bot',
              botId: 'bot-2',
              engine: 'mercury',
              paused: false,
              readiness: { state: 'ready' }
            }
          ]
        }
      case 'bots.list':
        return {
          bots: [bot('bot-1', 'Planner'), bot('bot-2', 'Helper')].map((entry) => ({
            bot: entry,
            openItems: 0,
            needsYou: 0,
            newestLine: null
          })),
          allPaused: false,
          drafts: []
        }
      default:
        return undefined
    }
  }
  return {
    sendRequest: async (method: string, params?: unknown): Promise<RpcResponse> => {
      const result = answer(method, params)
      return result === undefined
        ? {
            id: method,
            ok: false,
            error: { code: 'not_found', message: `${method} is not part of this check` }
          }
        : { id: method, ok: true, result }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}
