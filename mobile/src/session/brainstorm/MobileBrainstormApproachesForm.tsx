import { Text, View } from 'react-native'
import type { BrainstormAnswer } from '../../../../src/shared/agent-session-brainstorm/brainstorm-events'
import type { BrainstormStepOf } from '../../../../src/shared/agent-session-brainstorm/brainstorm-steps'
import type { MobileBrainstormDraft } from './mobile-brainstorm-answers'
import {
  BrainstormActionRow,
  BrainstormButton,
  BrainstormChoiceRow,
  BrainstormMarkdown,
  BrainstormTextField,
  brainstormStyles
} from './MobileBrainstormControls'

type Props = {
  step: BrainstormStepOf<'approaches'>
  draft: MobileBrainstormDraft
  disabled: boolean
  error: string | null
  onDraft: (patch: MobileBrainstormDraft) => void
  onSubmit: (answer: BrainstormAnswer) => void
}

export function MobileBrainstormApproachesForm({
  step,
  draft,
  disabled,
  error,
  onDraft,
  onSubmit
}: Props): React.JSX.Element {
  const pick = draft.pick
  const comment = draft.comment?.trim()
  return (
    <View>
      {step.approaches.map((approach) => (
        <BrainstormChoiceRow
          key={approach.id}
          label={approach.title}
          badge={approach.recommended ? 'Recommended' : undefined}
          selected={pick === approach.id}
          disabled={disabled}
          onPress={() => onDraft({ pick: approach.id })}
        >
          <View style={brainstormStyles.section}>
            <BrainstormMarkdown text={approach.summary_md} />
            {approach.pros.map((pro) => (
              <Text key={`pro:${pro}`} style={brainstormStyles.muted}>{`+ ${pro}`}</Text>
            ))}
            {approach.cons.map((con) => (
              <Text key={`con:${con}`} style={brainstormStyles.muted}>{`- ${con}`}</Text>
            ))}
            {approach.sources.map((source) => (
              <Text key={source.url} style={brainstormStyles.muted}>
                {source.title}
              </Text>
            ))}
          </View>
        </BrainstormChoiceRow>
      ))}
      <BrainstormTextField
        value={draft.comment ?? ''}
        onChangeText={(text) => onDraft({ comment: text })}
        placeholder="Add a note (optional)"
        disabled={disabled}
      />
      <BrainstormActionRow error={error}>
        <BrainstormButton
          label="Submit"
          primary
          disabled={disabled || pick === undefined}
          onPress={() =>
            pick !== undefined &&
            onSubmit({ kind: 'approaches', pick, ...(comment ? { comment } : {}) })
          }
        />
      </BrainstormActionRow>
    </View>
  )
}
