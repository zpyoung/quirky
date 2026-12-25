import { randomUUID } from 'node:crypto'
import type { ResourceViewDefinition } from '../../../shared/plugins/resource-view-definition'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../shared/structured-agent-session-mutation'
import { resourceViewUses } from '../../../shared/plugins/resource-view-definition'
import type { ViewSpec } from '../../../shared/view-spec/view-spec-types'
import type { PublishResourceViewCard } from '../../plugins/plugin-resource-views'
import type { StructuredAgentSessionHost } from './structured-agent-session-host'

/** What an app without saved views shows in the card's place: what the view is, and none of its data. */
export function resourceViewDescription({
  title,
  description,
  sources,
  blocks
}: ResourceViewDefinition): ViewSpec {
  const uses = resourceViewUses(blocks)
  return {
    title,
    root: {
      type: 'stack',
      children: [
        { type: 'callout', props: { tone: 'info', text: description } },
        {
          type: 'kv',
          props: {
            items: sources.map(({ id, provider, type, key }) => ({
              key: `${provider} · ${type} · ${key}`,
              value: uses.get(id)?.fields.join(', ') ?? id
            }))
          }
        },
        {
          type: 'callout',
          props: {
            tone: 'info',
            text: 'This is only a description. To preview the view and decide whether to save it, open this chat in an up-to-date Quirky app.'
          }
        }
      ]
    }
  }
}

function envelope(method: string, sessionId: string, fields: Record<string, unknown>) {
  return {
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    // View writes are admitted by the calling chat, not by a fence.
    expectedRuntimeFence: 1,
    payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
  }
}

/** Shows previews through the same views that `quirky view` opens in a chat. */
export function resourceViewChatCards(
  ensureHost: () => Promise<Pick<StructuredAgentSessionHost, 'views'> | null>
): PublishResourceViewCard {
  return async ({ sessionId }, { projectKey, viewId, content: { definition } }) => {
    const host = await ensureHost()
    if (!host) {
      return null
    }
    const { views } = host
    const card = {
      spec: resourceViewDescription(definition),
      title: definition.title,
      placement: 'inline' as const,
      resourceView: { projectKey, viewId }
    }
    const opened = await views.open({
      envelope: envelope('agentSession.view.open', sessionId, card),
      ...card
    })
    return {
      close: async () => {
        const target = { viewId: opened.viewId }
        // The chat may be gone by then, and its card with it.
        await views
          .close({ envelope: envelope('agentSession.view.close', sessionId, target), ...target })
          .catch(() => undefined)
      }
    }
  }
}
