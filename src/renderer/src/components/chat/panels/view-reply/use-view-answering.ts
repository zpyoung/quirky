import { useEffect, useMemo } from 'react'
import { structuredSessionOperationId } from '@/components/native-chat/structured-agent-session-operation-id'
import type {
  ViewDecisionMode,
  ViewInteractionState,
  ViewReplyValue,
  ViewReplyValues
} from '../../../../../../shared/view-spec/view-interaction-types'
import {
  initialViewReplyDraft,
  replySizeError
} from '../../../../../../shared/view-spec/view-reply-validation'
import type { ViewSpec } from '../../../../../../shared/view-spec/view-spec-types'
import { viewAnswerPhase, type ViewAnswerPhase, type ViewReplySurface } from './view-answer-phase'
import {
  acceptViewRevision,
  disengageView,
  editViewDraft,
  engageView,
  resendViewReply,
  settleViewReply,
  showViewDraftProblems,
  submitViewReply,
  useViewReplyProgress,
  type ViewReplyRefusal
} from './view-reply-progress'
import {
  carriedDraft,
  outgoingAnswers,
  submittedValues,
  type OutgoingAnswer
} from './view-reply-values'

/** A view that may be answered: which one, how the journal has it, and the chat to answer through. */
export type ViewAnswerSource = {
  replyKey: string
  viewId: string
  standing: ViewInteractionState | null
  surface: ViewReplySurface | undefined
}

export type ViewAnswering = {
  phase: ViewAnswerPhase
  refusal: ViewReplyRefusal | null
  mode: ViewDecisionMode | undefined
  /** `held` controls keep focus and answer nothing for now; `off` ones never answer again. */
  controls: 'live' | 'held' | 'off'
  entries: ViewReplyValues
  outgoing: OutgoingAnswer[]
  /** Fields to mark as wrong. */
  problemIds: ReadonlySet<string>
  tooLong: boolean
  /** The action of the submission on its way. */
  submittingActionId: string | undefined
  engage: () => void
  disengage: () => void
  change: (id: string, value: ViewReplyValue | undefined) => void
  /** The first field that stops the submit, or null when none does. */
  press: (actionId: string) => string | null
  /** Continues on the version now shown, with or without the entries made on the older one. */
  review: (keepEntries: boolean) => void
  /** Null while there is no connection to ask over. */
  askAgain: (() => void) | null
}

/** The attributes of an inert control: a held one keeps the focus that a disabled one would lose. */
export function inertControlProps(controls: ViewAnswering['controls']): {
  disabled?: true
  'aria-disabled'?: true
} {
  switch (controls) {
    case 'live':
      return {}
    case 'held':
      return { 'aria-disabled': true }
    case 'off':
      return { disabled: true }
  }
}

function controlsFor(phase: ViewAnswerPhase): ViewAnswering['controls'] {
  switch (phase.kind) {
    case 'open':
      return 'live'
    case 'inactive':
    case 'answered':
      return 'off'
    default:
      return 'held'
  }
}

/** Everything the controls of one drawn view need. Without a source they answer nothing. */
export function useViewAnswering(
  spec: ViewSpec,
  source: ViewAnswerSource | undefined
): ViewAnswering {
  const key = source?.replyKey ?? null
  const standing = source?.standing ?? null
  const progress = useViewReplyProgress(key)
  useEffect(() => {
    if (key !== null && standing !== null) {
      settleViewReply(key, standing)
    }
  }, [key, progress, standing])
  return useMemo(() => {
    const { draft, refusal, submission } = progress
    const phase = viewAnswerPhase(standing, progress, source?.surface)
    const version = standing?.status === 'available' ? standing.version : 0
    const fresh = initialViewReplyDraft(spec, version)
    const carried =
      phase.kind === 'review' && draft ? carriedDraft(spec, version, draft.values) : null
    const entries = (carried ?? draft ?? fresh).values
    const { answers, problemIds } = outgoingAnswers(spec, entries)
    const answer = source?.surface?.answer ?? null
    const live = phase.kind === 'open' && key !== null && answer !== null
    const values = submittedValues(spec, entries)
    const tooLong = replySizeError(values) !== undefined
    return {
      phase,
      refusal,
      mode: spec.interaction?.mode,
      controls: controlsFor(phase),
      entries,
      outgoing: answers,
      problemIds: new Set([
        ...(draft?.showProblems && phase.kind === 'open' ? problemIds : []),
        ...(phase.kind === 'open' ? (refusal?.fieldIds ?? []) : [])
      ]),
      tooLong,
      submittingActionId: submission?.reply.actionId,
      engage: () => {
        if (live) {
          engageView(key, fresh)
        }
      },
      disengage: () => {
        if (key !== null) {
          disengageView(key)
        }
      },
      change: (id, value) => {
        if (live) {
          engageView(key, fresh)
          editViewDraft(key, id, value)
        }
      },
      press: (actionId) => {
        if (!live || !source || tooLong) {
          return null
        }
        engageView(key, fresh)
        if (problemIds.length > 0) {
          showViewDraftProblems(key)
          return problemIds[0] ?? null
        }
        submitViewReply(key, answer, {
          operationId: structuredSessionOperationId(),
          reply: { viewId: source.viewId, expectedVersion: version, actionId, values }
        })
        return null
      },
      review: (keepEntries) => {
        if (key !== null && phase.kind === 'review') {
          acceptViewRevision(
            key,
            keepEntries && carried ? carried : fresh,
            keepEntries && phase.edited
          )
        }
      },
      askAgain:
        key === null || answer === null
          ? null
          : () => {
              resendViewReply(key, answer)
            }
    }
  }, [key, progress, source, spec, standing])
}
