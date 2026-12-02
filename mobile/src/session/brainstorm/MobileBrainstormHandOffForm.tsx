import { Text, View } from 'react-native'
import type { BrainstormAnswer } from '../../../../src/shared/agent-session-brainstorm/brainstorm-events'
import type { BrainstormStepOf } from '../../../../src/shared/agent-session-brainstorm/brainstorm-steps'
import {
  handOffOptions,
  recommendedChoice,
  type MobileBrainstormDraft
} from './mobile-brainstorm-answers'
import {
  BrainstormActionRow,
  BrainstormButton,
  BrainstormChoiceRow,
  brainstormStyles
} from './MobileBrainstormControls'

type Props = {
  step: BrainstormStepOf<'hand-off'>
  workspaceKind: 'git' | 'folder' | undefined
  draft: MobileBrainstormDraft
  disabled: boolean
  error: string | null
  onDraft: (patch: MobileBrainstormDraft) => void
  onSubmit: (answer: BrainstormAnswer) => void
}

/** Where implementation happens and by what process; a folder workspace has no worktree to offer. */
export function MobileBrainstormHandOffForm({
  step,
  workspaceKind,
  draft,
  disabled,
  error,
  onDraft,
  onSubmit
}: Props): React.JSX.Element {
  const options = handOffOptions(step, workspaceKind)
  const where = draft.where ?? recommendedChoice(options.where)?.id
  const process = draft.process ?? recommendedChoice(options.process)?.id
  return (
    <View>
      <Text style={brainstormStyles.eyebrow}>Where</Text>
      {options.where.map((choice) => (
        <BrainstormChoiceRow
          key={choice.id}
          label={choice.label}
          description={choice.description}
          selected={where === choice.id}
          disabled={disabled}
          onPress={() => onDraft({ where: choice.id })}
        />
      ))}
      <Text style={brainstormStyles.eyebrow}>Process</Text>
      {options.process.map((choice) => (
        <BrainstormChoiceRow
          key={choice.id}
          label={choice.label}
          description={choice.description}
          badge={choice.recommended ? 'Recommended' : undefined}
          selected={process === choice.id}
          disabled={disabled}
          onPress={() => onDraft({ process: choice.id })}
        />
      ))}
      <BrainstormActionRow error={error}>
        <BrainstormButton
          label="Start implementation"
          primary
          disabled={disabled || where === undefined || process === undefined}
          onPress={() =>
            where !== undefined &&
            process !== undefined &&
            onSubmit({ kind: 'hand-off', where, process })
          }
        />
      </BrainstormActionRow>
    </View>
  )
}
