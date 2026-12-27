// The objective a chat's candidates belong to: its name, starting a new one only after an
// explicit say-so, and hands back to current or earlier objectives for browsing.

import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { translate } from '@/i18n/i18n'
import type {
  PiCandidateObjectiveState,
  PiCandidateObjectiveView
} from '../../../../../shared/pi-candidate-checkpoint'

type SectionProps = {
  objectiveState: PiCandidateObjectiveState
  viewRevision: string | null
  confirmingObjective: boolean
  busyKey: string | null
  allowedPathsText: string
  onAllowedPathsChange: (text: string) => void
  onBackToCurrent: () => void
  onBeginConfirm: () => void
  onCancelConfirm: () => void
  onConfirm: () => void
  onViewEarlier: (revision: string) => void
}

function objectiveNameOf(objective: PiCandidateObjectiveView): string {
  return (
    objective.label ??
    (objective.seq === 0
      ? translate('components.chat.candidates.initialObjective', 'Initial objective')
      : translate('components.chat.candidates.objectiveNumber', 'Objective {{seq}}', {
          seq: objective.seq
        }))
  )
}

/** The objective line and its explicit advance flow, shown only when the host answered. */
export function CandidateObjectiveSection({
  objectiveState,
  viewRevision,
  confirmingObjective,
  busyKey,
  allowedPathsText,
  onAllowedPathsChange,
  onBackToCurrent,
  onBeginConfirm,
  onCancelConfirm,
  onConfirm,
  onViewEarlier
}: SectionProps): React.JSX.Element {
  const viewingEarlier = viewRevision !== null && viewRevision !== objectiveState.current.revision
  const viewed =
    objectiveState.objectives.find(
      (objective) => objective.revision === (viewRevision ?? objectiveState.current.revision)
    ) ?? objectiveState.current
  const allowedPathsLine =
    viewed.allowedPaths && viewed.allowedPaths.length > 0 ? viewed.allowedPaths.join(', ') : null
  return (
    <div className="flex flex-col gap-1">
      {viewingEarlier ? (
        <>
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.chat.candidates.viewingObjective',
              'Viewing objective: {{name}}',
              {
                name: objectiveNameOf(viewed)
              }
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.chat.candidates.currentObjective',
              'Current objective: {{name}}',
              {
                name: objectiveNameOf(objectiveState.current)
              }
            )}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.chat.candidates.objectiveCurrent',
            'Objective: {{name}} (current)',
            { name: objectiveNameOf(objectiveState.current) }
          )}
        </p>
      )}
      {allowedPathsLine !== null ? (
        <p className="text-xs text-muted-foreground">
          {translate('components.chat.candidates.allowedPaths', 'Allowed paths: {{paths}}', {
            paths: allowedPathsLine
          })}
        </p>
      ) : null}
      {viewingEarlier ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.chat.candidates.viewingEarlier',
              'Viewing an earlier objective. Its candidates stay browsable and copyable.'
            )}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busyKey !== null}
            onClick={onBackToCurrent}
          >
            {translate('components.chat.candidates.backToCurrent', 'Back to current objective')}
          </Button>
        </div>
      ) : confirmingObjective ? (
        <div className="flex flex-col gap-1">
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.chat.candidates.confirmObjective',
              'Start a new objective? Candidates, verification and restores stay under the current one; the new objective starts empty.'
            )}
          </p>
          <label
            htmlFor="candidate-objective-allowed-paths"
            className="text-xs text-muted-foreground"
          >
            {translate(
              'components.chat.candidates.allowedPathsLabel',
              'Allowed paths for progress observation (optional)'
            )}
          </label>
          <Input
            id="candidate-objective-allowed-paths"
            aria-describedby="candidate-objective-allowed-paths-note"
            value={allowedPathsText}
            onChange={(event) => onAllowedPathsChange(event.target.value)}
            placeholder={translate(
              'components.chat.candidates.allowedPathsPlaceholder',
              'Allowed paths (optional, comma-separated)'
            )}
          />
          <p id="candidate-objective-allowed-paths-note" className="text-xs text-muted-foreground">
            {translate(
              'components.chat.candidates.allowedPathsNote',
              'Observation filter only: progress counts as a gain only for changes inside these paths. This does not restrict what the agent can edit.'
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busyKey !== null}
              onClick={() => onCancelConfirm()}
            >
              {translate('components.chat.candidates.cancelPreview', 'Cancel')}
            </Button>
            <Button type="button" size="xs" disabled={busyKey !== null} onClick={onConfirm}>
              {busyKey === 'objective' ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {translate('components.chat.candidates.startObjective', 'Start new objective')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busyKey !== null}
            onClick={() => onBeginConfirm()}
          >
            {translate('components.chat.candidates.newObjective', 'Start a new objective')}
          </Button>
          {objectiveState.objectives
            .filter((objective) => objective.revision !== objectiveState.current.revision)
            .map((objective) => (
              <Button
                key={objective.revision}
                type="button"
                variant="ghost"
                size="xs"
                disabled={busyKey !== null}
                onClick={() => onViewEarlier(objective.revision)}
              >
                {translate('components.chat.candidates.earlierObjective', 'Earlier: {{name}}', {
                  name: objectiveNameOf(objective)
                })}
              </Button>
            ))}
        </div>
      )}
    </div>
  )
}
