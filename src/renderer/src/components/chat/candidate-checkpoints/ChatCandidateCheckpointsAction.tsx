// The chat header's way into candidate checkpoints. Shown only when the owning host
// advertises them, so an older host's chat simply has no button.

import { useRef, useState } from 'react'
import { History } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useStructuredAgentSessionLaunchDraft } from '@/lib/structured-agent-session-launch-registry'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { CandidateCheckpointsDialog } from './CandidateCheckpointsDialog'

export function ChatCandidateCheckpointsAction({
  target,
  sessionId
}: {
  target: RuntimeClientTarget
  sessionId: string
}): React.JSX.Element | null {
  const button = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const support = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
  )
  const exportSupport = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY
  )
  const objectiveSupport = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY
  )
  const draft = useStructuredAgentSessionLaunchDraft(sessionId)
  if (support !== 'supported' || draft) {
    return null
  }
  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="ghost"
        size="xs"
        title={translate(
          'components.chat.candidates.hint',
          'Candidate checkpoints: pin, compare and take back workspace states'
        )}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <History aria-hidden="true" />
        <span className="sr-only @4xl/header:not-sr-only">
          {translate('components.chat.candidates.action', 'Candidates')}
        </span>
      </Button>
      {open ? (
        <CandidateCheckpointsDialog
          target={target}
          sessionId={sessionId}
          supportsExport={exportSupport === 'supported'}
          objectiveSupport={objectiveSupport}
          onClose={() => setOpen(false)}
          returnFocus={() => button.current?.focus({ preventScroll: true })}
        />
      ) : null}
    </>
  )
}
