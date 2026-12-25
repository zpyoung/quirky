import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import {
  FRESH_START_NOTE_LIMIT,
  FreshStartPreviewSchema,
  FreshStartResultSchema,
  type FreshStartEndingLimit,
  type FreshStartItem,
  type FreshStartItemKind,
  type FreshStartItemStanding,
  type FreshStartLeftKind,
  type FreshStartPreview,
  type FreshStartRefusal
} from '../../shared/fresh-start'
import {
  AGENT_SESSION_FRESH_START_METHOD,
  AGENT_SESSION_FRESH_START_PREVIEW_METHOD
} from '../../shared/rpc-contract/structured-agent-session-fresh-start-params'
import { buildMutationEnvelope, invalid, publicCallOptions } from './chat-mutation-envelope'

type Shown = Extract<FreshStartPreview, { ok: true }>

const KIND_WORDS: Record<FreshStartItemKind, string> = {
  request: 'Your request',
  message: 'You said earlier',
  steering: 'You added while it worked',
  goal: 'Goal',
  pin: 'Pinned by you',
  workspace: 'Workspace',
  check: 'Check',
  file: 'File',
  attempt: 'Earlier attempt',
  claim: 'The agent said this passed'
}

const STANDING_WORDS: Record<FreshStartItemStanding, string | null> = {
  approved: null,
  verified: 'passed, checked by Quirky',
  failed: 'failed',
  open: 'not verified',
  missing: 'missing',
  unverified: 'not verified'
}

const LEFT_WORDS: Record<FreshStartLeftKind, string> = {
  'agent-messages': 'agent messages',
  'tool-calls': 'tool calls with output',
  'unsent-messages': 'messages not sent yet',
  'older-messages': 'older messages of yours',
  'cut-characters': 'characters cut from long messages of yours',
  'suggested-pins': 'pins the agent suggested',
  'unfinished-calls': 'unfinished tool calls',
  'specialist-answers': 'answers of specialists'
}

const ENDING_LIMIT_WORDS: Record<FreshStartEndingLimit, string> = {
  time: "This chat's time limit ends with it. The new chat has none.",
  cost: "This chat's cost limit ends with it. The new chat has none.",
  isolation: 'This chat works without your own settings. The new chat uses them.'
}

const REFUSALS: Record<FreshStartRefusal, { code: string; message: string }> = {
  changed: {
    code: 'conflict',
    message: 'The chat or a file you named changed since that preview. Look at a new one.'
  },
  'nothing-asked': { code: 'conflict', message: 'This chat has no request to go on with.' },
  unsupported: { code: 'unavailable', message: 'This chat can’t be started fresh.' },
  'person-only': { code: 'unauthorized', message: 'Only a person can start a chat fresh.' },
  'agent-running': {
    code: 'unavailable',
    message:
      'Quirky couldn’t confirm that this chat’s agent stopped, so it started no second one. Try again.'
  },
  'create-failed': {
    code: 'unavailable',
    message: 'The new chat could not be made. Your files and this chat are as they were.'
  },
  unavailable: { code: 'unavailable', message: 'The host couldn’t start this chat fresh.' },
  unrecognized: { code: 'unavailable', message: 'The host couldn’t start this chat fresh.' }
}

function refused(reason: FreshStartRefusal): RuntimeClientError {
  const { code, message } = REFUSALS[reason]
  return new RuntimeClientError(code, message, { reason })
}

function unreadable(): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_runtime_response',
    'The host sent a malformed answer about a fresh start.',
    { reason: 'invalid_fresh_start' }
  )
}

function itemLines({ kind, standing, text }: FreshStartItem): string {
  const words = STANDING_WORDS[standing]
  return `  ${KIND_WORDS[kind]}${words ? ` (${words})` : ''}: ${text.replaceAll('\n', '\n    ')}`
}

function previewLines(sessionId: string, preview: Shown): string {
  if (preview.startedAs) {
    return `This request goes on in ${preview.startedAs}.`
  }
  const { corrections } = preview
  return [
    'Carried over:',
    ...preview.kept.map(itemLines),
    ...(preview.left.length > 0
      ? [
          'Left behind in this chat:',
          ...preview.left.map(({ kind, count }) => `  ${count} ${LEFT_WORDS[kind]}`)
        ]
      : []),
    ...(preview.endingLimits ?? []).map((limit) => ENDING_LIMIT_WORDS[limit]),
    ...(corrections
      ? [
          corrections.costUnknown
            ? 'Automatic corrections left: 0, because the cost of this request is unknown'
            : `Automatic corrections left: ${corrections.remaining}`
        ]
      : []),
    ...(preview.isWorking
      ? ['Work is still going on in this chat. Starting fresh stops all of it.']
      : []),
    'Your files and this chat stay as they are. Start the new chat with:',
    `  quirky chat fresh-start ${sessionId} --preview ${preview.previewId} --yes`
  ].join('\n')
}

async function readPreview(ctx: HandlerContext, sessionId: string) {
  const response = await ctx.client.call<unknown>(
    AGENT_SESSION_FRESH_START_PREVIEW_METHOD,
    { sessionId },
    publicCallOptions()
  )
  const { data } = FreshStartPreviewSchema.safeParse(response.result)
  if (!data) {
    throw unreadable()
  }
  if (!data.ok) {
    throw refused(data.reason)
  }
  return { response, preview: data }
}

export const CHAT_FRESH_START_HANDLERS: Record<string, CommandHandler> = {
  'chat fresh-start': async (ctx) => {
    const sessionId = getRequiredStringFlag(ctx.flags, 'session')
    const note = getOptionalStringFlag(ctx.flags, 'note')?.trim()
    if (note && note.length > FRESH_START_NOTE_LIMIT) {
      throw invalid(`--note takes at most ${FRESH_START_NOTE_LIMIT} characters`)
    }
    if (!ctx.flags.has('yes')) {
      const { response, preview } = await readPreview(ctx, sessionId)
      const { ok: _ok, ...shown } = preview
      printResult({ ...response, result: { sessionId, started: false, ...shown } }, ctx.json, () =>
        previewLines(sessionId, preview)
      )
      return
    }
    const previewId =
      getOptionalStringFlag(ctx.flags, 'preview') ??
      (await readPreview(ctx, sessionId)).preview.previewId
    const fields = { previewId, ...(note ? { note } : {}) }
    const response = await ctx.client.call<unknown>(
      AGENT_SESSION_FRESH_START_METHOD,
      {
        envelope: buildMutationEnvelope({
          method: AGENT_SESSION_FRESH_START_METHOD,
          sessionId,
          fields,
          expectedRuntimeFence: null
        }),
        ...fields
      },
      publicCallOptions(true)
    )
    const { data } = FreshStartResultSchema.safeParse(response.result)
    if (!data) {
      throw unreadable()
    }
    if (!data.ok) {
      throw refused(data.reason)
    }
    const result = {
      sessionId,
      started: true,
      startedAs: data.sessionId,
      alreadyStarted: data.existing === true
    }
    printResult({ ...response, result }, ctx.json, ({ startedAs, alreadyStarted }) =>
      alreadyStarted
        ? `This request already goes on in ${startedAs}.`
        : `Started fresh in ${startedAs}.`
    )
  }
}
