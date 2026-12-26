import { translate } from '@/i18n/i18n'
import {
  handoffArtifacts,
  LOOP_HANDOFF_VERSION,
  LoopHandoffPolicySchema,
  type LoopHandoffConfig,
  type LoopHandoffPolicy
} from '../../../shared/fork-loops/loop-handoff'
import type { HandoffResourceRef } from '../../../packages/plugin-sdk/handoff'
import { mergeExactCopies } from './loop-exact-copies'
import { LoopExactCopies } from './LoopExactCopies'
import { SelectField, TextField } from './LoopLabeledFields'
import { mergeList } from './user-change-merge'

export type LoopHandoffDraft = {
  /** `session` leaves the choice to the loop's session setting. */
  handoffPolicy: LoopHandoffPolicy | 'session'
  handoffFiles: string
  handoffCopies: readonly HandoffResourceRef[]
}

export function handoffPolicyLabel(policy: LoopHandoffPolicy): string {
  switch (policy) {
    case 'continue':
      return translate('fork.loops.handoff.policy.continue', 'The same conversation')
    case 'handoff':
      return translate('fork.loops.handoff.policy.handoff', 'Verified results and notes')
    case 'evidence-only':
      return translate('fork.loops.handoff.policy.evidenceOnly', 'Verified results only')
    case 'clean':
      return translate('fork.loops.handoff.policy.clean', 'The task only')
    case 'adaptive':
      return translate('fork.loops.handoff.policy.adaptive', 'Whatever fits its progress')
  }
}

export function handoffDraft(handoff: LoopHandoffConfig | undefined): LoopHandoffDraft {
  return {
    handoffPolicy: handoff?.policy ?? 'session',
    handoffFiles: (handoff?.artifacts ?? []).map(({ path }) => path).join('\n'),
    handoffCopies: handoff?.resources ?? []
  }
}

/** The paths typed into a field that takes one per line. */
export function pathLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/** The field that a problem in the handoff belongs to, from the issue's path below it. */
export function handoffErrorField(path: readonly PropertyKey[]): 'handoffCopies' | 'handoffFiles' {
  return path[0] === 'resources' ? 'handoffCopies' : 'handoffFiles'
}

/** Keeps what the form doesn't show: approved digests and the named checkpoint. */
export function handoffFromDraft(
  { handoffPolicy, handoffFiles, handoffCopies }: LoopHandoffDraft,
  current?: LoopHandoffConfig
): LoopHandoffConfig | undefined {
  if (handoffPolicy === 'session') {
    return undefined
  }
  const { artifacts: _artifacts, resources: _resources, ...kept } = current ?? {}
  const artifacts = handoffArtifacts(pathLines(handoffFiles), current)
  return {
    ...kept,
    version: LOOP_HANDOFF_VERSION,
    policy: handoffPolicy,
    ...(artifacts.length > 0 ? { artifacts } : {}),
    ...(handoffCopies.length > 0 ? { resources: [...handoffCopies] } : {})
  }
}

/** Merges the fields the form shows; everything else in the handoff stays as the host has it. */
export function mergeHandoff(
  draft: LoopHandoffDraft,
  opened: LoopHandoffConfig | undefined,
  live: LoopHandoffConfig | undefined
): LoopHandoffConfig | undefined {
  const before = handoffDraft(opened)
  const current = handoffDraft(live)
  return handoffFromDraft(
    {
      handoffPolicy:
        draft.handoffPolicy === before.handoffPolicy ? current.handoffPolicy : draft.handoffPolicy,
      // based on the user's list, so the order they chose survives
      handoffFiles:
        draft.handoffFiles === before.handoffFiles
          ? current.handoffFiles
          : mergeList(
              pathLines(before.handoffFiles),
              pathLines(current.handoffFiles),
              pathLines(draft.handoffFiles)
            ).join('\n'),
      handoffCopies: mergeExactCopies(
        before.handoffCopies,
        draft.handoffCopies,
        current.handoffCopies
      )
    },
    live
  )
}

export function LoopHandoffFields({
  draft,
  errors,
  copiesWorkspace,
  update,
  idPrefix
}: {
  draft: LoopHandoffDraft
  errors: ReadonlySet<string>
  /** Where to read the project's exact copies; null when another computer has them. */
  copiesWorkspace: string | null
  update: (patch: Partial<LoopHandoffDraft>) => void
  idPrefix: string
}): React.JSX.Element {
  return (
    <>
      <SelectField
        label={translate('fork.loops.handoff.label', 'What each new iteration inherits')}
        hint={
          draft.handoffPolicy === 'session'
            ? undefined
            : translate(
                'fork.loops.handoff.hint',
                'Used instead of the session setting. The task, your steering notes and the limits always carry over.'
              )
        }
        value={draft.handoffPolicy}
        options={[
          {
            value: 'session',
            label: translate('fork.loops.handoff.useSession', 'Follow the session setting')
          },
          ...LoopHandoffPolicySchema.options.map((value) => ({
            value,
            label: handoffPolicyLabel(value)
          }))
        ]}
        onChange={(value) => {
          const policy = LoopHandoffPolicySchema.safeParse(value)
          update({ handoffPolicy: policy.success ? policy.data : 'session' })
        }}
      />
      {draft.handoffPolicy === 'session' ? null : (
        <>
          <TextField
            id={`${idPrefix}-handoff-files`}
            rows={2}
            label={translate('fork.loops.handoff.files', 'Files to point new sessions to')}
            hint={translate('fork.loops.handoff.filesHint', 'One path in the workspace per line.')}
            value={draft.handoffFiles}
            error={
              errors.has('handoffFiles')
                ? translate(
                    'fork.loops.handoff.errorFiles',
                    'Enter up to 20 paths inside the workspace.'
                  )
                : undefined
            }
            onChange={(handoffFiles) => update({ handoffFiles })}
          />
          <LoopExactCopies
            chosen={draft.handoffCopies}
            workspace={copiesWorkspace}
            isTooMany={errors.has('handoffCopies')}
            onChange={(handoffCopies) => update({ handoffCopies })}
            idPrefix={idPrefix}
          />
        </>
      )}
    </>
  )
}
