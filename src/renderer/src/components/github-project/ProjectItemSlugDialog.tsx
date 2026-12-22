// Why: when a Project row's `content.repository` does not match any
// registered Quirky repo, the main `GitHubItemDialog` cannot be used in
// repo-backed mode — it requires a `repoPath` for label/assignee pickers
// and conversation details. Per design doc §Dialog editing from Project
// rows, the dialog for unknown-repo rows is allowed to be a simplified
// surface (conversation + title/body/labels/assignees/comments) with
// Files, Checks, and review-thread tabs hidden. This component is that
// simplified surface; it also routes every write through slug-addressed
// mutation helpers and patches the Project table cache on success.
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import React from 'react'
import { WorkItemSheet } from '@/components/work-item-sheet'
import type { GitHubWorkItemProjectOrigin } from '@/components/github/github-work-item-identity'
import { SlugDialogBody } from './slug-dialog/SlugDialogBody'
import { translate } from '@/i18n/i18n'

type Props = {
  projectOrigin: GitHubWorkItemProjectOrigin | null
  sourceTarget: RuntimeClientTarget
  onClose: () => void
}

export default function ProjectItemSlugDialog({
  projectOrigin,
  sourceTarget,
  onClose
}: Props): React.JSX.Element {
  return (
    <WorkItemSheet
      open={projectOrigin !== null}
      title={translate(
        'auto.components.github.project.ProjectItemSlugDialog.4450efea9c',
        'GitHub item'
      )}
      description={translate(
        'auto.components.github.project.ProjectItemSlugDialog.e55a5c4e68',
        'Project row preview.'
      )}
      onClose={onClose}
      className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-[720px] lg:max-w-[860px]"
      onEscapeKeyDown={(event) => {
        // Why: Radix sees Escape before the title field, so leave it to cancel the edit.
        if (
          event.target instanceof Element &&
          event.target.closest('[data-project-item-title-editor]')
        ) {
          event.preventDefault()
        }
      }}
    >
      {projectOrigin ? (
        <SlugDialogBody
          projectOrigin={projectOrigin}
          sourceTarget={sourceTarget}
          onClose={onClose}
        />
      ) : null}
    </WorkItemSheet>
  )
}
