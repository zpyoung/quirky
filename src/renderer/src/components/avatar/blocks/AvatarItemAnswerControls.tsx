import { useMemo, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AskCard } from '@/components/fork-ask-question-tool/AskCard'
import type { AskCardModel } from '@/components/fork-ask-question-tool/ask-card-model'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { InboxItem } from '../../../../../shared/avatar/avatar-types'
import { parseRoutableExecutionHostId } from '../../../../../shared/execution-host'
import type { AskAnswers } from '../../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { WatcherTarget } from '../../../../../shared/fork-heimdall/fleet-types'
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
const WATCHER_SOURCE_WAIT_MS = 15_000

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
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const open = async (): Promise<void> => {
    const owner = parseRoutableExecutionHostId(item.hostId)
    setOpening(true)
    setError(null)
    const opened =
      owner?.kind === 'runtime' &&
      (await openPairedItemSource(item, owner.environmentId).catch(() => false))
    if (!opened) {
      setError(
        translate(
          'components.avatar.blocks.sourceUnavailable',
          'Could not open this item on {{host}}.',
          { host }
        )
      )
    }
    setOpening(false)
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="outline"
        size="xs"
        data-testid="avatar-open-on-source"
        disabled={opening}
        onClick={() => void open()}
      >
        <ExternalLink aria-hidden="true" />
        {translate('components.avatar.blocks.openOnHost', 'Open on {{host}}', { host })}
      </Button>
      <DecisionActionError error={error} />
    </div>
  )
}

function pairingRevisionFor(
  state: Pick<AppState, 'runtimeEnvironments'>,
  environmentId: string
): number | undefined {
  const owner = state.runtimeEnvironments.find((candidate) => candidate.id === environmentId)
  return owner?.pairingRevision ?? owner?.createdAt
}

async function readPairedWatcherTarget(
  environmentId: string,
  watcherId: string
): Promise<WatcherTarget | null> {
  const pairingRevision = pairingRevisionFor(useAppStore.getState(), environmentId)
  if (pairingRevision === undefined) {
    return null
  }
  const read = (state: AppState): WatcherTarget | null | undefined => {
    if (state.heimdallFleetError || pairingRevisionFor(state, environmentId) !== pairingRevision) {
      return null
    }
    return state.heimdallFleet?.entries.find(
      ({ target }) =>
        target.connectionId === environmentId &&
        target.watcherId === watcherId &&
        target.pairingRevision === pairingRevision
    )?.target
  }
  await useAppStore.getState().hydrateHeimdallFleet()
  const current = read(useAppStore.getState())
  if (current !== undefined) {
    return current
  }
  // Fleet hydration returns a snapshot before newly synced owners publish their entries.
  const { promise, resolve } = Promise.withResolvers<WatcherTarget | null>()
  const finish = (target: WatcherTarget | null): void => {
    clearTimeout(timeout)
    unsubscribe()
    resolve(target)
  }
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    if (
      state.heimdallFleet === previous.heimdallFleet &&
      state.heimdallFleetError === previous.heimdallFleetError &&
      state.runtimeEnvironments === previous.runtimeEnvironments
    ) {
      return
    }
    const target = read(state)
    if (target !== undefined) {
      finish(target)
    }
  })
  const timeout = setTimeout(() => finish(null), WATCHER_SOURCE_WAIT_MS)
  return promise
}

async function openPairedItemSource(item: InboxItem, environmentId: string): Promise<boolean> {
  if (item.kind === 'heimdall-approval') {
    const target = await readPairedWatcherTarget(environmentId, item.source.id)
    const fresh = useAppStore.getState()
    if (!target || pairingRevisionFor(fresh, environmentId) !== target.pairingRevision) {
      return false
    }
    fresh.openHeimdallPage()
    fresh.selectHeimdallWatcher(target)
    return true
  }
  const store = useAppStore.getState()
  const id = item.source.workstreamId
  const workstream = id === undefined ? null : await store.loadPairedWorkstream(environmentId, id)
  if (
    !workstream ||
    (item.kind === 'workstream-decision' &&
      !workstream.decisions?.some(({ id }) => id === item.source.id))
  ) {
    return false
  }
  store.openWorkstreamDashboard(workstream.id)
  if (item.kind === 'workstream-decision') {
    store.openDecisionDetail(workstream.id, item.source.id)
  }
  return true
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
