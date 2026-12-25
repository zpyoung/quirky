import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { AGENT_SESSION_KNOWLEDGE_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import {
  knowledgeProblemWords,
  noProjectWords,
  offWords
} from '../../../../../shared/project-knowledge/knowledge-provenance-words'
import {
  KNOWLEDGE_ID_PREFIX,
  inReviewOrder,
  type KnowledgeEvent,
  type ProjectKnowledgeInspection
} from '../../../../../shared/project-knowledge/project-knowledge'
import { AGENT_SESSION_KNOWLEDGE_METHOD } from '../../../../../shared/rpc-contract/structured-agent-session-knowledge-params'
import { ProjectKnowledgeEntry } from './ProjectKnowledgeEntry'
import { ProjectKnowledgeForm } from './ProjectKnowledgeForm'
import type { InspectedChat } from './use-chat-inspection'
import { useProjectKnowledge } from './use-project-knowledge'

function KnowledgeList(chat: InspectedChat): React.JSX.Element {
  const { target, sessionId } = chat
  const { inspection, failed, changing, problem, reload, change } = useProjectKnowledge(chat)
  /** Null until the form was opened. */
  const [adding, setAdding] = useState<boolean | null>(null)
  const readHistory = async (historyOf: string): Promise<readonly KnowledgeEvent[]> => {
    const { history } = await callRuntimeRpc<ProjectKnowledgeInspection>(
      target,
      AGENT_SESSION_KNOWLEDGE_METHOD,
      { sessionId, historyOf }
    )
    return history?.events ?? []
  }
  const retry = failed ? (
    <div role="alert" className="flex items-center justify-between gap-2 text-xs">
      <span className="text-destructive">{knowledgeProblemWords(translate, 'not-reached')}</span>
      <Button type="button" variant="outline" size="xs" onClick={reload}>
        {translate('components.chat.context.retry', 'Retry')}
      </Button>
    </div>
  ) : null
  if (!inspection) {
    return (
      retry ?? (
        <p role="status" className="text-xs text-muted-foreground">
          {translate('components.chat.knowledge.loading', 'Loading project knowledge…')}
        </p>
      )
    )
  }
  if (!inspection.project) {
    return <p className="text-xs text-muted-foreground">{noProjectWords(translate)}</p>
  }
  const off = offWords(translate, inspection)
  const entries = inReviewOrder(inspection.entries)
  return (
    <>
      {retry}
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.chat.knowledge.description',
          'What chats on {{project}} established. The few entries about this chat’s work are sent after your pins.',
          { project: inspection.project.name }
        )}
      </p>
      {off ? (
        <p
          role="status"
          className="rounded-md bg-status-warning-background p-2 text-xs text-status-warning-foreground"
        >
          {off}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {knowledgeProblemWords(translate, problem)}
        </p>
      ) : null}
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.chat.knowledge.empty',
            'Nothing yet. The agent can propose entries, and you can add your own.'
          )}
        </p>
      ) : (
        <ul className="space-y-2">
          {entries.map((entry) => (
            <ProjectKnowledgeEntry
              key={entry.id}
              entry={entry}
              entries={entries}
              changing={changing}
              change={change}
              readHistory={readHistory}
            />
          ))}
        </ul>
      )}
      {adding ? (
        <ProjectKnowledgeForm
          changing={changing}
          cancel={() => setAdding(false)}
          save={(words) =>
            change({
              kind: 'add',
              id: `${KNOWLEDGE_ID_PREFIX}${createBrowserUuid()}`,
              entry: { ...words, conditions: [] }
            })
          }
        />
      ) : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          autoFocus={adding === false}
          onClick={() => setAdding(true)}
        >
          {translate('components.chat.knowledge.add', 'Add an entry')}
        </Button>
      )}
    </>
  )
}

/** What the chat's project has learned, below the pins it is sent with. */
export function ProjectKnowledge(chat: InspectedChat): React.JSX.Element {
  const support = useStructuredAgentSessionHostCapabilityState(
    chat.target,
    AGENT_SESSION_KNOWLEDGE_RUNTIME_CAPABILITY
  )
  const title = translate('components.chat.knowledge.title', 'Project knowledge')
  return (
    <section aria-label={title} className="space-y-2 border-t border-border pt-4">
      <h3 className="text-sm font-medium">{title}</h3>
      {support === 'supported' ? (
        <KnowledgeList {...chat} />
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
          {support === 'unsupported'
            ? translate(
                'components.chat.knowledge.olderHost',
                'Update Quirky on this chat’s computer to see what its project has learned.'
              )
            : translate(
                'components.chat.context.hostUnknown',
                'Waiting for this chat’s computer to answer…'
              )}
        </p>
      )}
    </section>
  )
}
