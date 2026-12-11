import { useEffect, useState } from 'react'
import { GitBranchPlus } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { requestFirstWorkBranchName } from '@/runtime/first-work-branch-name'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { FirstWorkBranchNameResult } from '../../../../shared/branch-name-from-work'

export function WorktreeBranchNameMenuItem({
  worktreeId,
  branch,
  host
}: {
  worktreeId: string
  branch: string
  host: ExecutionHostId
}) {
  const [naming, setNaming] = useState<FirstWorkBranchNameResult | null>(null)
  useEffect(() => {
    let current = true
    void requestFirstWorkBranchName(worktreeId, branch, host, 'available').then(
      (result) => {
        if (current) {
          setNaming(result)
        }
      },
      () => undefined
    )
    return () => {
      current = false
    }
  }, [worktreeId, branch, host])
  if (!naming?.available) {
    return null
  }
  const run = async () => {
    const result = await requestFirstWorkBranchName(
      worktreeId,
      branch,
      host,
      naming.retry ? 'retry' : 'regenerate'
    ).catch(() => null)
    if (!result?.renamed) {
      toast.error(
        translate(
          'sourceControl.autoName.tryAgainFailed',
          'The branch could not be renamed. Check the current branch and try again.'
        )
      )
    }
  }
  return (
    <DropdownMenuItem onSelect={() => void run()}>
      <GitBranchPlus className="size-3.5" />
      {naming.retry
        ? translate('sourceControl.autoName.retry', 'Retry rename')
        : translate('sourceControl.autoName.tryAgain', 'Try another branch name')}
    </DropdownMenuItem>
  )
}
