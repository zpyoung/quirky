import { useMemo, useState } from 'react'
import { View } from 'react-native'
import { splitViewSpec } from '../../src/shared/view-spec/stored-view-spec'
import type { AcceptedViewReply } from '../../src/shared/view-spec/view-interaction-types'
import { checkViewReply } from '../../src/shared/view-spec/view-reply-validation'
import type { AnswerView } from '../../src/shared/view-spec/view-reply-progress'
import { utf8Length } from '../../src/shared/view-spec/view-spec-check-state'
import type { ViewSpec } from '../../src/shared/view-spec/view-spec-types'
import type { VisualRenderItem } from '../../src/shared/view-spec/visual-item-spec'
import {
  MobileDecisionHostContext,
  type MobileDecisionHost
} from '../src/session/decisions/mobile-decision-host-context'
import { MobileDecisionCard } from '../src/session/decisions/MobileDecisionCard'

const NARROW = 320
const LARGE_TEXT = 1.6

const CHOICE: ViewSpec = {
  title: 'Ship the release?',
  interaction: { version: 1, mode: 'action', text: 'Ship the release now, or wait a day?' },
  root: {
    type: 'stack',
    children: [
      {
        type: 'status-list',
        props: {
          items: [
            { label: 'Unit tests', state: 'ok', detail: '412 passed' },
            { label: 'Crash rate', state: 'warn', detail: '0.4%, up from 0.1%' }
          ]
        }
      },
      { type: 'button', props: { label: 'Ship now', action: 'ship', variant: 'primary' } },
      { type: 'button', props: { label: 'Wait a day', action: 'wait' } }
    ]
  }
}

const FORM: ViewSpec = {
  title: 'Release settings',
  interaction: { version: 1, mode: 'form', text: 'Which channel, and how many days to bake?' },
  root: {
    type: 'stack',
    children: [
      {
        type: 'field',
        props: {
          question: {
            id: 'channel',
            type: 'select',
            question: 'Which channel?',
            required: true,
            options: [
              { value: 'stable', label: 'Stable' },
              { value: 'beta', label: 'Beta' }
            ]
          }
        }
      },
      {
        type: 'field',
        props: {
          question: {
            id: 'bake-days',
            type: 'number',
            question: 'Days to bake?',
            required: true,
            integer: true,
            min: 0,
            max: 30,
            default: 2
          }
        }
      },
      { type: 'button', props: { label: 'Use this plan', action: 'save', variant: 'primary' } }
    ]
  }
}

function published(
  viewId: string,
  spec: ViewSpec,
  reply: AcceptedViewReply | undefined
): VisualRenderItem {
  const { content, interaction } = splitViewSpec(spec)
  const head = JSON.stringify(content)
  return {
    itemId: viewId,
    revision: reply ? 2 : 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'visual',
      viewId,
      version: 1,
      placement: 'inline',
      title: spec.title,
      spec: { head, byteLength: utf8Length(head), digest: viewId, truncated: false },
      ...(interaction ? { interaction: { ...interaction, ...(reply ? { reply } : {}) } } : {})
    }
  }
}

/** One chat's decision on a host that checks an answer by the real rules and keeps the first. */
function DecisionOnHost({
  viewId,
  spec,
  fontScale
}: {
  viewId: string
  spec: ViewSpec
  fontScale: number
}) {
  const [accepted, setAccepted] = useState<AcceptedViewReply>()
  const host = useMemo<MobileDecisionHost>(() => {
    const answer: AnswerView = async ({ actionId, values, expectedVersion }, operationId) => {
      const checked = checkViewReply(spec, { actionId, values })
      if (!checked.ok) {
        return { ok: false, reason: 'invalid-values' }
      }
      const reply = { ...checked.reply, viewVersion: expectedVersion, messageId: operationId }
      setAccepted(reply)
      return { ok: true, reply, delivery: 'sent', replayed: false }
    }
    return {
      hostKey: 'render-check-host',
      sessionId: 'render-check-chat',
      surface: { support: 'supported', answer, delivery: () => 'sent' },
      turnUndo: null,
      isWorking: false
    }
  }, [spec])
  const item = useMemo(() => published(viewId, spec, accepted), [accepted, spec, viewId])
  return (
    <MobileDecisionHostContext.Provider value={host}>
      <MobileDecisionCard item={item} fontScale={fontScale} />
    </MobileDecisionHostContext.Provider>
  )
}

/** A choice at the chat's normal size above a form in large text, both as wide as a small phone. */
export function DecisionCardScene() {
  return (
    <View style={{ width: NARROW, maxWidth: '100%', padding: 12, gap: 24 }}>
      <DecisionOnHost viewId="choice" spec={CHOICE} fontScale={1} />
      <DecisionOnHost viewId="form" spec={FORM} fontScale={LARGE_TEXT} />
    </View>
  )
}
