const CLEARING_BETA = 'context-management-2025-06-27'
const COMPACTION_BETAS = ['compact-2026-09-04', 'thinking-binding-controls-2026-08-01']

function withBetas(payload, betas) {
  return { ...payload, betas: [...new Set([...(payload.betas ?? []), ...betas])] }
}

function blocksOf(messages) {
  return messages.flatMap((message) => (Array.isArray(message.content) ? message.content : []))
}

function lastUserText(messages) {
  const content = messages.findLast((message) => message.role === 'user')?.content
  return typeof content === 'string' ? content : content?.map((block) => block.text ?? '').join('')
}

function clearingRequest(payload, { edit, maxTokens }) {
  return {
    ...withBetas(payload, [CLEARING_BETA]),
    max_tokens: maxTokens,
    context_management: { edits: [edit] }
  }
}

/**
 * Rewrites a chat's requests to follow on-demand compaction: the request for `compactPrompt`
 * becomes a summary of the request before it, and later ones open with the signed block.
 */
function createCompactionSwap() {
  let summarized
  let block
  return {
    keep(signedBlock) {
      block = structuredClone(signedBlock)
    },
    rewrite(payload, { compactPrompt, maxTokens }) {
      const request = {
        ...withBetas(payload, COMPACTION_BETAS),
        max_tokens: maxTokens,
        thinking: { ...payload.thinking, block_binding: { prefix_mismatch_behavior: 'error' } }
      }
      if (block) {
        const kept = payload.messages.slice(summarized.length)
        const messages = [{ role: 'assistant', content: [block] }, ...kept]
        const keptThinking = blocksOf(kept).filter((entry) =>
          ['thinking', 'redacted_thinking'].includes(entry.type)
        ).length
        return { stage: 'continue', keptThinking, request: { ...request, messages } }
      }
      if (summarized && lastUserText(payload.messages) === compactPrompt) {
        const compaction = { type: 'summarize' }
        return { stage: 'compact', request: { ...request, messages: summarized, compaction } }
      }
      summarized = structuredClone(payload.messages)
      return { stage: 'talk', request }
    }
  }
}

// types and counts only, so that no reply text reaches the log
function describeResponseEvent(data) {
  if (data.type === 'message_start') {
    return { inputTransformations: data.message?.input_transformations?.length }
  }
  if (data.type === 'content_block_start') {
    return { block: data.content_block?.type }
  }
  if (data.type === 'message_delta') {
    return {
      stopReason: data.delta?.stop_reason,
      inputTransformations: data.input_transformations?.length,
      appliedEdits: data.context_management?.applied_edits?.map((edit) => ({
        type: edit.type,
        clearedToolUses: edit.cleared_tool_uses
      }))
    }
  }
  return null
}

/**
 * Adds the Claude checks' behavior to the test extension. `probe` is `{ readConfig(), log(entry) }`.
 * Both hook sets always load, so each hook acts only when its own config key is set.
 * It must never read or log credentials or request headers.
 */
export function registerClaudeHooks(pi, probe) {
  const compaction = createCompactionSwap()
  let watching = false

  pi.on('before_provider_request', ({ payload }) => {
    const { contextClearing, signedCompaction } = probe.readConfig()
    watching = Boolean(contextClearing || signedCompaction)
    if (contextClearing) {
      const toolResults = blocksOf(payload.messages).filter((block) => block.type === 'tool_result')
      probe.log({ type: 'claude-request', toolResults: toolResults.length })
      return clearingRequest(payload, contextClearing)
    }
    if (signedCompaction) {
      const { request, ...facts } = compaction.rewrite(payload, signedCompaction)
      probe.log({ type: 'claude-request', ...facts })
      return request
    }
    return undefined
  })

  pi.on('provider_stream_event', ({ data }) => {
    if (!watching) {
      return
    }
    // pi-bolt drops this block, so the raw event is the only place it can be read
    if (data.type === 'content_block_start' && data.content_block?.type === 'compaction') {
      compaction.keep(data.content_block)
    }
    const facts = describeResponseEvent(data)
    if (facts) {
      probe.log({ type: 'claude-response', ...facts })
    }
  })
}
