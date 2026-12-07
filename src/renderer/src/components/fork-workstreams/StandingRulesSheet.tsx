import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { selectActiveRules } from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { StandingRule } from '../../../../shared/fork-workstreams/workstream-decision-types'
import { DecisionActionError, useWorkstreamMutationAction } from './WorkstreamDecisionBatchRow'
import { WorkstreamPermissionSwitches } from './WorkstreamPermissionSwitches'

function RuleRow({
  rule,
  fromNumber,
  disabled,
  onRemove
}: {
  rule: StandingRule
  fromNumber: number | null
  disabled: boolean
  onRemove: () => void
}): React.JSX.Element {
  return (
    <li data-testid="standing-rule" className="flex items-center gap-2 py-1.5 text-sm">
      <span className="min-w-0 flex-1">{rule.text}</span>
      {fromNumber !== null ? (
        <span className="shrink-0 text-xs text-muted-foreground">
          {translate(
            'components.fork-workstreams.dashboard.rulesFromDecision',
            'from decision #{{number}}',
            { number: fromNumber }
          )}
        </span>
      ) : null}
      <Button type="button" variant="ghost" size="xs" disabled={disabled} onClick={onRemove}>
        {translate('components.fork-workstreams.dashboard.rulesRemove', 'Remove')}
      </Button>
    </li>
  )
}

/** Your standing rules for one workstream, with add and remove, above the fixed list that always comes to you. */
export function StandingRulesSheet({
  workstreamId,
  onClose
}: {
  workstreamId: string
  onClose: () => void
}): React.JSX.Element {
  const rules = useAppStore((state) => selectActiveRules(state, workstreamId))
  const decisions = useAppStore((state) => state.workstreamsById[workstreamId]?.decisions)
  const settings = useAppStore((state) => state.workstreamsById[workstreamId]?.settings)
  const [text, setText] = useState('')
  const action = useWorkstreamMutationAction(workstreamId)
  const trimmed = text.trim()

  const add = (): void => {
    if (trimmed === '' || action.pending) {
      return
    }
    void action.run('ruleAdd', { id: workstreamId, text: trimmed }).then((ok) => {
      if (ok) {
        setText('')
      }
    })
  }

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <SheetContent side="right" aria-describedby={undefined} data-testid="standing-rules-sheet">
        <SheetHeader>
          <SheetTitle>
            {translate('components.fork-workstreams.dashboard.rulesSheetTitle', 'Standing rules')}
          </SheetTitle>
        </SheetHeader>
        <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pb-4">
          <section data-testid="standing-rules-list" className="flex flex-col gap-1">
            <h3 className="text-sm font-semibold">
              {translate(
                'components.fork-workstreams.dashboard.rulesTitle',
                'Your rules for this workstream'
              )}
            </h3>
            {rules.length === 0 ? (
              <p data-testid="standing-rules-empty" className="text-sm text-muted-foreground">
                {translate(
                  'components.fork-workstreams.dashboard.rulesEmpty',
                  'No rules yet. Add one, for example “no new dependencies without asking”.'
                )}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {rules.map((rule) => (
                  <RuleRow
                    key={rule.id}
                    rule={rule}
                    fromNumber={
                      rule.fromDecisionId === null
                        ? null
                        : (decisions?.find((decision) => decision.id === rule.fromDecisionId)
                            ?.number ?? null)
                    }
                    disabled={action.pending}
                    onRemove={() => {
                      void action.run('ruleRemove', { id: workstreamId, ruleId: rule.id })
                    }}
                  />
                ))}
              </ul>
            )}
          </section>
          <div className="flex items-center gap-1.5">
            <Input
              value={text}
              disabled={action.pending}
              className="min-w-0 flex-1"
              aria-label={translate('components.fork-workstreams.dashboard.rulesAdd', 'Add a rule')}
              placeholder={translate(
                'components.fork-workstreams.dashboard.rulesAddPlaceholder',
                'Add a rule, for example “always run the full api test suite before a PR”'
              )}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  add()
                }
              }}
            />
            <Button type="button" disabled={action.pending || trimmed === ''} onClick={add}>
              {translate('components.fork-workstreams.dashboard.rulesAddButton', 'Add')}
            </Button>
          </div>
          <DecisionActionError error={action.error} />
          {settings ? (
            <WorkstreamPermissionSwitches workstreamId={workstreamId} settings={settings} />
          ) : null}
          <section data-testid="standing-rules-floor" className="flex flex-col gap-1">
            <h3 className="text-sm font-semibold">
              {translate(
                'components.fork-workstreams.dashboard.rulesAlwaysToYou',
                'Always comes to you'
              )}
            </h3>
            <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
              <li>
                {translate(
                  'components.fork-workstreams.dashboard.rulesFloorOutside',
                  'Actions outside this workstream that Quirky asks you to approve'
                )}
              </li>
              <li>
                {translate(
                  'components.fork-workstreams.dashboard.rulesFloorScope',
                  'Changes to what this workstream sets out to do'
                )}
              </li>
              <li>
                {translate(
                  'components.fork-workstreams.dashboard.rulesFloorIrreversible',
                  'Anything that can’t be undone'
                )}
              </li>
            </ul>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  )
}
