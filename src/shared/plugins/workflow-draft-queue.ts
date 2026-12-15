import type { ChatValues } from './chat-workflow'

type SaveDraft = (values: ChatValues) => Promise<boolean>
type Draft = { values: ChatValues; fromPanel: boolean; save: SaveDraft }

export type WorkflowDraftQueue = {
  enqueue(values: ChatValues, fromPanel: boolean, save: SaveDraft): void
  flush(): Promise<boolean> | null
  clear(): void
}

export function createWorkflowDraftQueue(): WorkflowDraftQueue {
  const pending: Draft[] = []
  let writing: Promise<boolean> | null = null
  let generation = 0

  function flush() {
    if (writing || !pending.length) {
      return writing
    }
    const started = generation
    writing = (async () => {
      try {
        while (generation === started) {
          const draft = pending.shift()
          if (!draft) {
            return true
          }
          if (!(await draft.save(draft.values))) {
            if (generation === started) {
              const next = pending[0]
              if (next?.fromPanel !== draft.fromPanel) {
                pending.unshift(draft)
              } else if (draft.fromPanel) {
                next.values = { ...draft.values, ...next.values }
              }
            }
            return false
          }
        }
        return false
      } finally {
        if (generation === started) {
          writing = null
        }
      }
    })()
    return writing
  }

  return {
    enqueue(values: ChatValues, fromPanel: boolean, save: SaveDraft) {
      const last = pending.at(-1)
      if (last?.fromPanel === fromPanel) {
        last.values = fromPanel ? Object.assign(last.values, values) : values
      } else {
        pending.push({ values, fromPanel, save })
      }
      void flush()
    },
    flush,
    clear() {
      pending.length = 0
      generation++
      writing = null
    }
  }
}
