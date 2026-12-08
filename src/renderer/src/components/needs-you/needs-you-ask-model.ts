import { useMemo } from 'react'
import type { AskCardModel } from '@/components/fork-ask-question-tool/ask-card-model'
import { useAppStore } from '@/store'
import { parseHoldKey } from '../../../../shared/avatar/avatar-hold-keys'
import type { AskSelectQuestion } from '../../../../shared/fork-ask-question-tool/ask-question-schema'
import type { AskAnswers } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { isRemoteEntry } from './needs-you-presentation'

/**
 * The full ask behind an item, when this window holds it: an older host's ask is carried on the
 * entry, and one of this machine's own is in the asks state. Asks on a ledger host elsewhere have
 * only their item, so they answer by option or note.
 */
export function useNeedsYouAskModel(entry: NeedsYouEntry): AskCardModel | null {
  const pendingAsksByPaneKey = useAppStore((state) => state.pendingAsksByPaneKey)
  const globalAsks = useAppStore((state) => state.globalAsks)
  const { item, legacyAsk } = entry
  const local = !isRemoteEntry(entry)
  return useMemo(() => {
    const key = parseHoldKey(item.holdKey)
    const stored =
      legacyAsk ??
      (local && item.kind === 'ask' && key?.kind === 'ask'
        ? [...Object.values(pendingAsksByPaneKey).flat(), ...globalAsks].find(
            (candidate) => candidate.askId === key.askId
          )
        : undefined)
    if (stored?.spec == null) {
      return null
    }
    return {
      askId: stored.askId,
      status: stored.status,
      spec: stored.spec,
      partial: stored.partial,
      ...(stored.result ? { result: stored.result } : {})
    }
  }, [item.holdKey, item.kind, legacyAsk, local, pendingAsksByPaneKey, globalAsks])
}

export type InlineAskOption = { id: string; label: string; answers: AskAnswers }

/** One-click answers for an ask that is a single choice among options; null for anything else. */
export function inlineAskOptions(model: AskCardModel | null): InlineAskOption[] | null {
  const [question, ...rest] = model?.spec.questions ?? []
  if (question === undefined || rest.length > 0 || question.type !== 'select') {
    return null
  }
  return selectOptions(question)
}

function selectOptions(question: AskSelectQuestion): InlineAskOption[] {
  return question.options.map((option) => ({
    id: option.value,
    label: option.label,
    answers: { [question.id]: { value: option.value, label: option.label, source: 'option' } }
  }))
}
