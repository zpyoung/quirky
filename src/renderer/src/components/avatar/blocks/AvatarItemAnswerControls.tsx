import { useMemo, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AskCard } from '@/components/fork-ask-question-tool/AskCard'
import type { AskCardModel } from '@/components/fork-ask-question-tool/ask-card-model'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import type { InboxItem } from '../../../../../shared/avatar/avatar-types'
import type { AskAnswers } from '../../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import {
  DecisionActionError,
  DecisionAnswerControls,
  type DecisionAnswer
} from '../../fork-workstreams/WorkstreamDecisionBatchRow'
import { useAvatarChat } from './avatar-chat-context'
import { avatarItemControls, type AvatarItemControls } from './avatar-item-controls'
import { useAvatarHostName } from './avatar-item-labels'
import { useAvatarVerb } from './use-avatar-verb'

const NO_OPTIONS: never[] = []

function loopOptionLabel(option: 'extend' | 'resume' | 'stop'): string {
  switch (option) {
    case 'extend':
      return translate('components.avatar.blocks.loop.extend', 'Extend and resume')
    case 'resume':
      return translate('components.avatar.blocks.loop.resume', 'Resume')
    case 'stop':
      return translate('components.avatar.blocks.loop.stop', 'Stop')
  }
}

function useLocalAsk(askId: string | null): AskCardModel | null {
  const pendingAsksByPaneKey = useAppStore((state) => state.pendingAsksByPaneKey)
  const globalAsks = useAppStore((state) => state.globalAsks)
  return useMemo(() => {
    if (askId === null) {
      return null
    }
    const queued = [...Object.values(pendingAsksByPaneKey).flat(), ...globalAsks]
    const entry = queued.find((candidate) => candidate.askId === askId)
    return entry?.spec
      ? {
          askId: entry.askId,
          status: entry.status,
          spec: entry.spec,
          partial: entry.partial,
          ...(entry.result ? { result: entry.result } : {})
        }
      : null
  }, [askId, pendingAsksByPaneKey, globalAsks])
}

function LocalAskCard({
  model,
  onAnswered
}: {
  model: AskCardModel
  onAnswered: () => void
}): React.JSX.Element {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = (answers: AskAnswers, skipped: string[]): void => {
    setSubmitting(true)
    setError(null)
    callRuntimeRpc<{ committed: boolean }>({ kind: 'local' }, 'ask.answer', {
      askId: model.askId,
      answers,
      skipped
    })
      .then((result) => {
        if (result.committed) {
          onAnswered()
        } else {
          setError(
            translate('components.avatar.blocks.askGone', 'That question is no longer waiting.')
          )
        }
      })
      .catch((caught: unknown) => {
        setError(readIpcErrorDetail(caught) ?? String(caught))
      })
      .finally(() => setSubmitting(false))
  }
  return (
    <AskCard
      model={model}
      onSubmit={submit}
      onCancel={() => {}}
      isSubmitting={submitting}
      submitError={error}
    />
  )
}

/** Opens a remote item's own screen, where its host takes your answer. */
function OpenOnSourceButton({ item }: { item: InboxItem }): React.JSX.Element {
  const host = useAvatarHostName(item.hostId)
  const openWorkstreamDashboard = useAppStore((state) => state.openWorkstreamDashboard)
  const openDecisionDetail = useAppStore((state) => state.openDecisionDetail)
  const openHeimdallPage = useAppStore((state) => state.openHeimdallPage)
  const open = (): void => {
    const workstreamId = item.source.workstreamId
    if (item.kind === 'heimdall-approval' || workstreamId === undefined) {
      openHeimdallPage()
      return
    }
    openWorkstreamDashboard(workstreamId)
    if (item.kind === 'workstream-decision') {
      openDecisionDetail(workstreamId, item.source.id)
    }
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className="self-start"
      data-testid="avatar-open-on-source"
      onClick={open}
    >
      <ExternalLink aria-hidden="true" />
      {translate('components.avatar.blocks.openOnHost', 'Open on {{host}}', { host })}
    </Button>
  )
}

function DecisionControls({
  item,
  controls,
  disabled,
  onAnswer
}: {
  item: InboxItem
  controls: Extract<AvatarItemControls, { kind: 'decision' }>
  disabled: boolean
  onAnswer: (answer: DecisionAnswer) => void
}): React.JSX.Element {
  const decision = useAppStore((state) =>
    state.workstreamsById[controls.workstreamId]?.decisions?.find(
      (candidate) => candidate.id === controls.decisionId
    )
  )
  const options = decision ? (decision.presented?.options ?? decision.options) : NO_OPTIONS
  return (
    <DecisionAnswerControls
      key={item.id}
      options={options}
      allowText={options.length === 0}
      disabled={disabled}
      onAnswer={onAnswer}
    />
  )
}

/**
 * The answer controls for one item the avatar passed to you, chosen by kind and source host:
 * workstream decisions use the decision controls, asks the ask card, loops and watchers their
 * own buttons, finished or failed work a dismiss, and remote items only their own host can answer
 * get "Open on <host>". Outside the avatar's chat it answers on the local host.
 */
export function AvatarItemAnswerControls({ item }: { item: InboxItem }): React.JSX.Element {
  const controls = avatarItemControls(item)
  const verb = useAvatarVerb()
  const feed = useAvatarChat()
  const ask = useLocalAsk(controls.kind === 'ask' ? controls.askId : null)
  const answer = (value: DecisionAnswer): void => {
    void verb.run('avatar.answer', { itemId: item.id, ...value })
  }
  const body = ((): React.JSX.Element => {
    switch (controls.kind) {
      case 'open-on-source':
        return <OpenOnSourceButton item={item} />
      case 'decision':
        return (
          <DecisionControls
            item={item}
            controls={controls}
            disabled={verb.pending}
            onAnswer={answer}
          />
        )
      case 'ask':
        if (ask !== null) {
          return <LocalAskCard model={ask} onAnswered={() => feed?.refresh()} />
        }
        return (
          <DecisionAnswerControls
            options={NO_OPTIONS}
            allowText
            disabled={verb.pending}
            onAnswer={answer}
          />
        )
      case 'loop':
        return (
          <div className="flex flex-wrap gap-1.5">
            {controls.options.map((option) => (
              <Button
                key={option}
                type="button"
                variant="outline"
                size="xs"
                disabled={verb.pending}
                onClick={() => answer({ optionId: option })}
              >
                {loopOptionLabel(option)}
              </Button>
            ))}
          </div>
        )
      case 'approve':
        return (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="self-start"
            disabled={verb.pending}
            onClick={() => answer({ optionId: 'yes' })}
          >
            {translate('components.avatar.blocks.approve', 'Approve')}
          </Button>
        )
      case 'dismiss':
        return (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="self-start"
            disabled={verb.pending}
            onClick={() => void verb.run('avatar.answer', { itemId: item.id })}
          >
            {translate('components.avatar.items.dismiss', 'Dismiss')}
          </Button>
        )
      case 'escalation':
      case 'text':
        return (
          <DecisionAnswerControls
            options={NO_OPTIONS}
            allowText
            disabled={verb.pending}
            onAnswer={answer}
          />
        )
    }
  })()
  return (
    <div className="flex flex-col gap-1.5" data-avatar-controls={controls.kind}>
      {body}
      <DecisionActionError error={verb.error} />
    </div>
  )
}
