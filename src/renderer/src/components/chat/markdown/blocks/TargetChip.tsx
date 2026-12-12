import { useContext } from 'react'
import { CircleDot, FileText, GitCommitHorizontal, GitPullRequest } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import type { NativeChatChipTarget } from '../../../../../../shared/native-chat-chip-scan'
import { RuntimeContext } from '../runtime'

const ICONS: Record<NativeChatChipTarget['kind'], LucideIcon> = {
  issue: CircleDot,
  pr: GitPullRequest,
  commit: GitCommitHorizontal,
  path: FileText
}

/**
 * A resolved mention drawn as a chip showing exactly the text that was written, so selecting and
 * copying the reply reads the same as the prose. Clicking opens the target through the caller's
 * assets; a path opens at `line` when the resolver supplied one, else at its written line and column.
 */
export function TargetChip({
  text,
  target,
  line
}: {
  text: string
  target: NativeChatChipTarget
  line?: number
}) {
  const runtime = useContext(RuntimeContext)
  const Icon = ICONS[target.kind]
  const open = () => {
    const assets = runtime.current.assets
    if (target.kind === 'path') {
      const at = line ?? target.line
      assets?.openFile(target.path, at, at === target.line ? target.column : undefined)
      return
    }
    assets?.openChip?.(target)
  }
  return (
    <Badge asChild variant="promptPill">
      <button
        type="button"
        className="qmd-chip"
        data-chip-kind={target.kind}
        {...(target.kind === 'path' ? { 'data-path-chip': '', 'data-path': target.path } : {})}
        title={text}
        onClick={open}
      >
        <Icon aria-hidden="true" />
        <span>{text}</span>
      </button>
    </Badge>
  )
}
