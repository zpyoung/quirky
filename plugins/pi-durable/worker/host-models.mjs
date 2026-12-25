import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { streamSimple as streamMessages } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as streamChat } from '@earendil-works/pi-ai/api/openai-completions'
import { createProvider } from '@earendil-works/pi-ai/models'

const APIS = {
  messages: { api: 'anthropic-messages', stream: streamMessages, path: '/v1/messages' },
  chat: { api: 'openai-completions', stream: streamChat, path: '/v1/chat/completions' }
}
/** Never resolved: the host puts the real route on each request it allows. */
const HOST_BASE_URL = 'http://quirky-host.invalid'
/** The pi-ai clients want some key; the host replaces every header they would send it in. */
const NO_KEY = 'held-by-the-host'
const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
/** Large enough that a model the host no longer lists reaches the host, which says why it can't run. */
const UNLISTED_CONTEXT = 10_000_000

const refusal = (reason) =>
  new Response(
    JSON.stringify({
      type: 'error',
      error: {
        type: 'permission_error',
        message: `Quirky did not allow this request (${reason}).`
      }
    }),
    { status: 403, headers: { 'content-type': 'application/json' } }
  )

function modelFor({ provider, modelId, protocol, efforts, contextWindow, maxOutputTokens }) {
  return {
    id: modelId,
    name: modelId,
    provider,
    api: APIS[protocol].api,
    baseUrl: protocol === 'chat' ? `${HOST_BASE_URL}/v1` : HOST_BASE_URL,
    input: ['text'],
    cost: NO_COST,
    reasoning: efforts.length > 0,
    thinkingLevelMap: Object.fromEntries(efforts.map((effort) => [effort, effort])),
    contextWindow,
    maxTokens: maxOutputTokens,
    ...(protocol === 'messages' ? { compat: { forceAdaptiveThinking: true } } : {})
  }
}

/**
 * The models this host approved, added beside the stand-in one. The worker holds no credential: it
 * asks the host before every HTTP request, first, retried, compacting or a child's, and sends only
 * the route and one-attempt headers it is answered with.
 */
export function createHostModels(standIn) {
  const waiting = new Map()
  const compacting = new AsyncLocalStorage()
  let isAvailable = false
  let retryDelayMs
  let ask = null

  const answer = ({ call, ...reply }) => {
    waiting.get(call)?.(reply)
    waiting.delete(call)
  }

  const askHost = async (model, options) => {
    if (!isAvailable || !ask) {
      return { refused: 'no-host-models' }
    }
    const call = randomUUID()
    const { promise, resolve, reject } = Promise.withResolvers()
    const onAbort = () => reject(options.signal.reason)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    waiting.set(call, resolve)
    try {
      options.signal?.throwIfAborted()
      await ask({
        call,
        provider: model.provider,
        model: model.id,
        ...(options.reasoning ? { effort: options.reasoning } : {}),
        isCompaction: compacting.getStore() === true,
        providerSession: options.sessionId
      })
      return await promise
    } finally {
      waiting.delete(call)
      options.signal?.removeEventListener('abort', onAbort)
    }
  }

  const streamSimple = (protocol) => (model, request, options) =>
    APIS[protocol].stream(model, request, {
      ...options,
      apiKey: NO_KEY,
      // The harness retries, so that each attempt is asked for, counted and shown on its own.
      maxRetries: 0,
      fetch: async (_url, init) => {
        const { allowed, refused } = await askHost(model, options)
        return allowed
          ? fetch(allowed.url, {
              method: 'POST',
              headers: { ...allowed.headers, 'content-type': 'application/json' },
              body: init.body,
              signal: init.signal,
              redirect: 'error'
            })
          : refusal(refused)
      }
    })

  const providerOf = (id, models) => {
    const api = Object.fromEntries(
      Object.entries(APIS).map(([protocol, { api: name }]) => {
        const stream = streamSimple(protocol)
        return [name, { stream, streamSimple: stream }]
      })
    )
    return createProvider({
      id,
      models,
      api,
      auth: {
        apiKey: { name: 'Quirky host', resolve: async () => ({ auth: { apiKey: NO_KEY } }) }
      }
    })
  }

  const listed = new Map()
  const publish = (id) => standIn.models.setProvider(providerOf(id, [...listed.get(id).values()]))
  const add = (descriptor) => {
    const { provider, modelId } = descriptor
    listed.set(provider, (listed.get(provider) ?? new Map()).set(modelId, modelFor(descriptor)))
    publish(provider)
  }

  const getModel = standIn.models.getModel.bind(standIn.models)
  const completeSimple = standIn.models.completeSimple.bind(standIn.models)
  Object.assign(standIn.models, {
    completeSimple: (...request) => compacting.run(true, () => completeSimple(...request)),
    getModel: (provider, modelId) => {
      if (isAvailable && provider !== standIn.model.provider && !getModel(provider, modelId)) {
        add({
          provider,
          modelId,
          protocol: 'messages',
          efforts: [],
          contextWindow: UNLISTED_CONTEXT,
          maxOutputTokens: 1
        })
      }
      return getModel(provider, modelId)
    }
  })

  return {
    answer,
    askThrough: (sender) => {
      ask = sender
    },
    retryDelayMs: () => retryDelayMs,
    use(update) {
      isAvailable = true
      retryDelayMs = update.retryDelayMs
      listed.clear()
      update.models.forEach(add)
    }
  }
}
