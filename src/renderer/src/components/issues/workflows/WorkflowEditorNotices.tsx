import React from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { WorkflowDetail } from '../../../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowProblem } from '../../../../../shared/issues/workflows/workflow-types'
import { FlowProblemsBanner } from '../../flow-canvas/FlowProblemsBanner'
import { WorkflowFileDiff } from './workflow-editor-file-diff'
import { WorkflowWarningNotice } from './workflow-editor-notice'

type WorkflowEditorNoticesProps = {
  detail: WorkflowDetail | null
  liveRev: number | null
  /** The revision just saved as a proposal, until the next edit. */
  proposedRev: number | null
  /** The live revision's text while the file diff is open. */
  diffLive: string | null
  alsoRunsProblem: WorkflowProblem | null
  otherProblems: readonly WorkflowProblem[]
  saveError: string | null
  onToggleDiff: () => void
  onRestoreFile: () => void
  onOpenReview: (workflow: string) => void
}

function ReviewButton({ onClick }: { onClick: () => void }): React.JSX.Element {
  return (
    <Button type="button" variant="outline" size="xs" onClick={onClick}>
      {translate('issues.workflows.editor.review', 'Review')}
    </Button>
  )
}

function ProblemsBanner({ problems }: { problems: readonly WorkflowProblem[] }): React.JSX.Element {
  return (
    <FlowProblemsBanner
      slot="workflow-validation-banner"
      summary={
        <>
          <span className="font-semibold text-destructive">
            {problems.length === 1
              ? translate('issues.workflows.editor.oneProblem', '1 problem.')
              : translate('issues.workflows.editor.manyProblems', '{{total}} problems.', {
                  total: problems.length
                })}
          </span>{' '}
          {problems
            .map((problem) =>
              problem.line === undefined
                ? problem.message
                : translate('issues.workflows.editor.problemLine', 'Line {{line}}: {{message}}', {
                    line: problem.line,
                    message: problem.message
                  })
            )
            .join(' ')}
        </>
      }
      note={translate(
        'issues.workflows.editor.problemsNote',
        'Save stays disabled until these are fixed.'
      )}
    />
  )
}

/** Everything the editor says about the file above the canvas: invalid file, pending proposals and validation problems. */
export function WorkflowEditorNotices({
  detail,
  liveRev,
  proposedRev,
  diffLive,
  alsoRunsProblem,
  otherProblems,
  saveError,
  onToggleDiff,
  onRestoreFile,
  onOpenReview
}: WorkflowEditorNoticesProps): React.JSX.Element {
  const slug = detail?.slug ?? null
  const file = `${slug ?? ''}.yaml`
  return (
    <>
      {detail?.fileState === 'invalid' ? (
        <WorkflowWarningNotice
          slot="workflow-file-invalid"
          actions={
            <>
              <Button type="button" variant="outline" size="xs" onClick={onToggleDiff}>
                {translate('issues.workflows.editor.showDiff', 'Show diff')}
              </Button>
              {liveRev !== null ? (
                <Button type="button" variant="outline" size="xs" onClick={onRestoreFile}>
                  {translate('issues.workflows.editor.restoreRev', 'Restore rev {{rev}}', {
                    rev: liveRev
                  })}
                </Button>
              ) : null}
            </>
          }
        >
          {liveRev === null
            ? translate(
                'issues.workflows.editor.fileInvalidNoRev',
                '{{file}} was edited outside Quirky and has problems.',
                { file }
              )
            : translate(
                'issues.workflows.editor.fileInvalid',
                '{{file}} was edited outside Quirky and has problems. Rev {{rev}} keeps running until it is fixed.',
                { file, rev: liveRev }
              )}
        </WorkflowWarningNotice>
      ) : null}
      {diffLive !== null && slug ? (
        <WorkflowFileDiff workflow={slug} live={diffLive} file={detail?.yaml ?? ''} />
      ) : null}
      {detail?.proposed && proposedRev === null && slug ? (
        <WorkflowWarningNotice
          slot="workflow-proposal-waiting"
          actions={<ReviewButton onClick={() => onOpenReview(slug)} />}
        >
          {translate(
            'issues.workflows.editor.proposalWaiting',
            'Rev {{rev}} is waiting for your review.',
            { rev: detail.proposed.rev }
          )}
        </WorkflowWarningNotice>
      ) : null}
      {proposedRev !== null && slug ? (
        <WorkflowWarningNotice
          slot="workflow-saved-as-proposal"
          actions={<ReviewButton onClick={() => onOpenReview(slug)} />}
        >
          {translate(
            'issues.workflows.editor.savedAsProposal',
            'Saved as rev {{rev}}, a proposal. It goes live once you accept it.',
            { rev: proposedRev }
          )}
        </WorkflowWarningNotice>
      ) : null}
      {alsoRunsProblem ? (
        <FlowProblemsBanner
          slot="workflow-also-runs-banner"
          summary={alsoRunsProblem.message}
          note={translate(
            'issues.workflows.editor.alsoRunsNote',
            'Remove the start-work step, or turn off Also runs.'
          )}
        />
      ) : null}
      {otherProblems.length > 0 ? <ProblemsBanner problems={otherProblems} /> : null}
      {saveError ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {saveError}
        </p>
      ) : null}
    </>
  )
}
