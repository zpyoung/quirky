import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { doesNotWork, hookGap, works } from './check-outcomes.mjs'
import { CouldNotCheckError, readProbeLog } from './probe-run.mjs'

// Sonnet first, to keep plan use low
const MODEL_IDS = ['claude-sonnet-5-6', 'claude-opus-5-6']
// the hooks behind the claude-request and claude-response entries
const REQUEST_HOOKS = ['before_provider_request', 'provider_stream_event']
const CLEARING_EDIT = 'clear_tool_uses_20250919'
// pi-bolt's error for a reply it cannot read, so Claude did answer
const UNREAD_COMPACTION = /Unhandled stop reason: compaction/

/** A check that needs Claude. Its saved sentences never carry an error's own text. */
function claudeCheck({ id, title, run }) {
  return {
    id,
    title,
    model: 'claude',
    async run(context) {
      try {
        return await run(context)
      } catch (error) {
        if (error instanceof CouldNotCheckError) {
          throw error
        }
        return doesNotWork('pi-bolt stays up and answers the probe', 'it stopped or refused')
      }
    }
  }
}

async function startClaude(context, { args, config }) {
  // without --no-mcp, the user's own MCP servers would join these chats
  const piBolt = await context.startPiBolt({ config, args: ['--no-mcp', ...args] })
  const { providers } = await piBolt.request({ type: 'get_providers' })
  const signIn = providers.find((provider) => provider.id === 'anthropic')
  // an API key would bill an account the user did not offer to these checks
  if (!signIn?.configured || signIn.credential !== 'oauth') {
    throw new CouldNotCheckError("pi-bolt isn't signed in to a Claude subscription")
  }
  const { models } = await piBolt.request({ type: 'get_available_models' })
  const model = MODEL_IDS.map((modelId) =>
    models.find((entry) => entry.provider === 'anthropic' && entry.id === modelId)
  ).find(Boolean)
  return { piBolt, model }
}

async function selectModel(piBolt, model, level = 'low') {
  if (!model) {
    throw new CouldNotCheckError('pi-bolt lists no Claude 5.6 model')
  }
  await piBolt.request({ type: 'set_model', provider: model.provider, modelId: model.id })
  await piBolt.request({ type: 'set_thinking_level', level })
}

async function ask(piBolt, message) {
  let events
  try {
    ;({ events } = await piBolt.prompt(message))
  } catch (error) {
    if (error.message.startsWith('pi-bolt rejected prompt')) {
      throw new CouldNotCheckError('pi-bolt would not send the prompt to Claude')
    }
    throw error
  }
  const reply = events.findLast(
    (event) => event.type === 'message_end' && event.message.role === 'assistant'
  )?.message
  if (!reply) {
    throw new CouldNotCheckError('Claude sent no reply')
  }
  const failure = ['error', 'aborted'].includes(reply.stopReason)
    ? (reply.errorMessage ?? '')
    : null
  return { events, reply, failure }
}

function unreachableReason(status, message) {
  if (status === 429 || /rate.?limit|usage limit|extra usage|credit balance/i.test(message)) {
    return "the Claude plan's rate or usage limit was reached"
  }
  if (status === 401 || status === 403) {
    return 'Claude did not accept the sign-in for this request'
  }
  if (status >= 500 || message.includes('overloaded_error')) {
    return 'Claude was overloaded or unavailable'
  }
  return status === 400
    ? 'Claude rejected the request for a reason other than the option being tested'
    : 'the request to Claude did not complete'
}

/** Does-not-work only when the failure is Claude turning down `option` itself. */
function judgeFailure(message, { option, expected, actual }) {
  const status = Number(/^\d{3}\b/.exec(message)?.[0])
  const rejected = status === 400 || status === 404 || message.includes('invalid_request_error')
  if (rejected && option.test(message)) {
    return doesNotWork(expected, actual)
  }
  throw new CouldNotCheckError(unreachableReason(status, message))
}

function readEntries(context, type) {
  return readProbeLog(context.workspace.logFile).filter((entry) => entry.type === type)
}

const claudeModel = claudeCheck({
  id: 'claude-5-6-model',
  title: 'Claude 5.6 model',
  async run(context) {
    const file = path.join(context.workspace.projectDir, 'note.txt')
    writeFileSync(file, 'alpha\n')
    const { piBolt, model } = await startClaude(context, { args: ['--tools', 'read,edit'] })
    if (!model) {
      return doesNotWork('an Opus or Sonnet 5.6 model is listed', 'neither was listed')
    }
    await selectModel(piBolt, model)
    const { events, reply, failure } = await ask(
      piBolt,
      'note.txt holds the single line "alpha". Change it to "beta" with the edit tool, then reply "done".'
    )
    if (failure !== null) {
      return judgeFailure(failure, {
        option: /not_found_error|model: /,
        expected: 'Claude accepts the listed 5.6 model',
        actual: 'Claude rejected the model'
      })
    }
    if (reply.model !== model.id || reply.responseModel) {
      return doesNotWork('the listed 5.6 model answers', 'another model answered')
    }
    const edited = events.some(
      (event) => event.type === 'tool_execution_end' && event.toolName === 'edit' && !event.isError
    )
    return edited && readFileSync(file, 'utf8') === 'beta\n'
      ? works()
      : doesNotWork('the model changes the file with the edit tool', 'the turn ended without that')
  }
})

const contextClearing = claudeCheck({
  id: 'context-clearing',
  title: 'Context clearing',
  async run(context) {
    const names = ['first.txt', 'second.txt']
    for (const name of names) {
      const lines = Array.from({ length: 80 }, (_unused, line) => `${name} filler line ${line}`)
      writeFileSync(path.join(context.workspace.projectDir, name), `${lines.join('\n')}\n`)
    }
    const config = {
      observeHooks: true,
      contextClearing: {
        maxTokens: 1024,
        edit: {
          type: CLEARING_EDIT,
          trigger: { type: 'tool_uses', value: 1 },
          keep: { type: 'tool_uses', value: 1 }
        }
      }
    }
    const { piBolt, model } = await startClaude(context, { args: ['--tools', 'read'], config })
    await selectModel(piBolt, model)
    const { failure } = await ask(
      piBolt,
      `Read ${names.join(' and ')} with the read tool, then reply with only the word "done".`
    )
    if (failure !== null) {
      return judgeFailure(failure, {
        option: /context[-_]management|clear_tool_uses/i,
        expected: 'Claude accepts the context clearing option',
        actual: 'Claude rejected it'
      })
    }
    const gap = hookGap(readProbeLog(context.workspace.logFile), REQUEST_HOOKS)
    if (gap) {
      return gap
    }
    const requests = readEntries(context, 'claude-request')
    if (!requests.some((request) => request.toolResults > 1)) {
      throw new CouldNotCheckError('Claude made too few tool calls for anything to be cleared')
    }
    const applied = readEntries(context, 'claude-response')
      .flatMap((response) => response.appliedEdits ?? [])
      .some((edit) => edit.type === CLEARING_EDIT && edit.clearedToolUses > 0)
    return applied
      ? works()
      : doesNotWork(
          'Claude reports that it cleared an old tool result',
          'Claude accepted the option but reported nothing cleared'
        )
  }
})

const signedCompaction = claudeCheck({
  id: 'signed-compaction',
  title: 'Signed compaction through the extension, with Claude',
  async run(context) {
    const compactPrompt = 'Summarize this chat.'
    const config = { observeHooks: true, signedCompaction: { compactPrompt, maxTokens: 8000 } }
    const { piBolt, model } = await startClaude(context, { args: ['--no-tools'], config })
    // at low effort Claude sometimes skips thinking, which leaves nothing to keep
    await selectModel(piBolt, model, 'medium')
    const rejection = {
      option: /compaction|compact-\d|block_binding|prefix_mismatch|bound to a different/i,
      expected: 'Claude accepts signed compaction with the kept thinking'
    }

    const first = await ask(
      piBolt,
      'Which is the smallest positive integer leaving remainder 3 when divided by 7, 4 by 11, 5 by 13 and 6 by 17? Reply with the number only.'
    )
    if (first.failure !== null) {
      return judgeFailure(first.failure, { ...rejection, actual: 'it rejected the first turn' })
    }
    if (
      !first.reply.content.some((block) => block.type === 'thinking' && block.thinkingSignature)
    ) {
      throw new CouldNotCheckError('Claude did no thinking that could be kept')
    }

    // pi-bolt ends that turn in an error, having no such stop reason, so only the log judges it
    const summary = await ask(piBolt, compactPrompt)
    const responses = readEntries(context, 'claude-response')
    const summarized =
      responses.some((response) => response.block === 'compaction') &&
      responses.some((response) => response.stopReason === 'compaction')
    if (!summarized) {
      if (summary.failure !== null && !UNREAD_COMPACTION.test(summary.failure)) {
        return judgeFailure(summary.failure, {
          ...rejection,
          actual: 'it rejected the summary request'
        })
      }
      const gap = hookGap(readProbeLog(context.workspace.logFile), REQUEST_HOOKS)
      if (gap) {
        return gap
      }
      const sent = readEntries(context, 'claude-request').some(
        (request) => request.stage === 'compact'
      )
      return doesNotWork(
        'pi-bolt sends the summary request and shows the signed summary',
        sent ? 'no signed summary came through pi-bolt' : 'pi-bolt never sent the summary request'
      )
    }

    const before = readEntries(context, 'claude-response').length
    const next = await ask(piBolt, 'Reply with only the word "done".')
    const request = readEntries(context, 'claude-request').at(-1)
    if (request?.stage !== 'continue' || !(request.keptThinking > 0)) {
      return doesNotWork(
        'the next request carries the summary and the kept thinking',
        'pi-bolt left one of them out'
      )
    }
    if (next.failure !== null) {
      return judgeFailure(next.failure, {
        ...rejection,
        actual: 'it rejected the request that carried the summary'
      })
    }
    const reported = readEntries(context, 'claude-response')
      .slice(before)
      .filter((response) => response.inputTransformations !== undefined)
    if (reported.length === 0) {
      throw new CouldNotCheckError('Claude did not report whether it changed the input')
    }
    return reported.every((response) => response.inputTransformations === 0)
      ? works()
      : doesNotWork('the kept thinking survives unchanged', 'Claude reported a changed input')
  }
})

/** The checks that use the Claude sign-in. */
export const claudeChecks = [claudeModel, contextClearing, signedCompaction]
