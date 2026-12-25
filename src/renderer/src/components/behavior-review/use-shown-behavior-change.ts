import { useState } from 'react'
import type { CitedPassages } from '@/components/chat/cards/cited-patch-lines'
import type {
  BehaviorChange,
  BehaviorPassage
} from '../../../../shared/behavior-review/behavior-review'
import { fileHolding, passagesOf, type ShownFile } from './behavior-passages'

export type ShownBehaviorChange = {
  id: string
  passage: BehaviorPassage
  /** False for lines that no diff on screen holds. */
  inDiff: boolean
}

/** Takes the reader from a change to its lines: in the diff on screen where that holds them. */
export function useShownBehaviorChange({
  files,
  holds = () => true,
  onShowInDiff,
  onOpenFile
}: {
  files: readonly ShownFile[]
  /** Whether the diff shows the version that a passage is from. */
  holds?: (passage: BehaviorPassage) => boolean
  onShowInDiff: (cited: CitedPassages) => void
  /** Where to go for other lines. Without it they are for the caller to show. */
  onOpenFile?: (path: string, line: number) => void
}): { shown: ShownBehaviorChange | null; showChange: (change: BehaviorChange) => void } {
  const [shown, setShown] = useState<ShownBehaviorChange | null>(null)
  const diffOf = (passage: BehaviorPassage): string | undefined =>
    holds(passage) ? fileHolding(files, passage) : undefined
  const showChange = (change: BehaviorChange): void => {
    const passages = passagesOf(change)
    const inDiff = passages.find((passage) => diffOf(passage))
    const path = inDiff && diffOf(inDiff)
    const passage = inDiff ?? passages[0]
    if (!passage) {
      return
    }
    if (path) {
      setShown({ id: change.id, passage, inDiff: true })
      onShowInDiff({
        path,
        passages: passages.filter((one) => diffOf(one) === path),
        onMissing: () =>
          setShown((now) => (now?.id === change.id ? { ...now, inDiff: false } : now))
      })
    } else if (onOpenFile) {
      onOpenFile(passage.path, passage.line)
    } else {
      setShown({ id: change.id, passage, inDiff: false })
    }
  }
  return { shown, showChange }
}
