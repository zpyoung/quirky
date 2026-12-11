import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import type { AgentSessionReadSkillFileResult } from '../../../../../shared/rpc-contract/agent-session-read-skill-file-params'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { SharedSkillSource } from '../../../../../shared/native-chat-shared-skills'
import { ChatAppearanceScope } from '../chat-appearance-style'

type SkillFileState =
  | { state: 'loading' }
  | { state: 'ready'; file: AgentSessionReadSkillFileResult }
  | { state: 'gone' }
  | { state: 'failed' }

function useSkillFile(args: {
  sessionId: string
  target: RuntimeClientTarget
  path: string
}): SkillFileState {
  const { sessionId, target, path } = args
  const [read, setRead] = useState<{ path: string; result: SkillFileState } | null>(null)
  useEffect(() => {
    let stale = false
    callStructuredAgentSession<AgentSessionReadSkillFileResult>(
      target,
      'agentSession.readSkillFile',
      {
        sessionId,
        path
      }
    )
      .then(
        (file): SkillFileState => ({ state: 'ready', file }),
        (error: unknown): SkillFileState =>
          error instanceof RuntimeRpcCallError && error.code === 'not_found'
            ? { state: 'gone' }
            : { state: 'failed' }
      )
      .then((result) => {
        if (!stale) {
          setRead({ path, result })
        }
      })
    return () => {
      stale = true
    }
  }, [path, sessionId, target])
  return read?.path === path ? read.result : { state: 'loading' }
}

/**
 * A skill's SKILL.md as the chat's host reads it, in a scrollable monospace view. A skill that has
 * left the chat's view says so instead of showing a file.
 */
export function SkillFileDialog({
  sessionId,
  target,
  name,
  path,
  source,
  onClose
}: {
  sessionId: string
  target: RuntimeClientTarget
  name: string
  path: string
  source: SharedSkillSource | undefined
  onClose: () => void
}): React.JSX.Element {
  const file = useSkillFile({ sessionId, target, path })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription>
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              {source ? <Badge variant="secondary">{source.label}</Badge> : null}
              <span className="min-w-0 font-mono text-xs break-all">{path}</span>
            </span>
          </DialogDescription>
        </DialogHeader>
        <ChatAppearanceScope className="flex min-h-24 flex-col gap-2">
          {file.state === 'loading' ? (
            <p role="status" className="text-xs text-muted-foreground">
              {translate('components.chat.turn.skillFileLoading', 'Loading the skill…')}
            </p>
          ) : null}
          {file.state === 'gone' ? (
            <p role="status" className="text-sm text-muted-foreground">
              {translate('components.chat.turn.skillFileGone', 'This skill is no longer available')}
            </p>
          ) : null}
          {file.state === 'failed' ? (
            <p role="alert" className="text-sm text-destructive">
              {translate('components.chat.turn.skillFileFailed', 'Could not read this skill.')}
            </p>
          ) : null}
          {file.state === 'ready' ? (
            <>
              <pre
                data-skill-file=""
                className="scrollbar-sleek max-h-[60vh] overflow-auto rounded-md border border-border bg-chat-code-surface px-3 py-2 font-mono text-chat-code whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
              >
                {file.file.content}
              </pre>
              {file.file.truncated ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {translate(
                    'components.chat.turn.skillFileTruncated',
                    'Showing the start of this file. It is too long to show whole.'
                  )}
                </p>
              ) : null}
            </>
          ) : null}
        </ChatAppearanceScope>
      </DialogContent>
    </Dialog>
  )
}
