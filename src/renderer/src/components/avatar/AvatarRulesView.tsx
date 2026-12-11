import { useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { selectedRuleCoverage } from '../../../../shared/avatar/avatar-rules'
import { avatarRuleProjectName } from '../../../../shared/avatar/avatar-rule-project-label'
import type {
  AvatarCoverableKind,
  AvatarRule,
  RuleScope
} from '../../../../shared/avatar/avatar-types'
import type { AvatarRulesResult } from '../../../../shared/rpc-contract/avatar-params'
import { useWorkstreamMutationAction } from '../fork-workstreams/WorkstreamDecisionBatchRow'
import { avatarRuleRows, type AvatarRuleRow } from './avatar-rule-rows'
import { AvatarRuleFieldList } from './blocks/AvatarRuleConfirm'
import { AvatarRuleCoverage, AvatarRuleCoveragePicker } from './blocks/AvatarRuleCoverage'
import { openAvatarTab } from './open-avatar-tab'
import { confirmAvatarRule, removeAvatarRule, useAvatarState } from './use-avatar-state'

function formatDay(at: number): string {
  return new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' })
}

function useScopeLabel(scope: RuleScope, projectName: string | null = null): string {
  const name = useAppStore((s) => {
    if (scope.id === null) {
      return null
    }
    if (scope.kind === 'repo') {
      return s.repos.find((repo) => repo.id === scope.id)?.displayName ?? null
    }
    if (scope.kind === 'workstream') {
      return s.workstreamsById[scope.id]?.name ?? null
    }
    return null
  })
  if (scope.kind === 'project') {
    return projectName === null
      ? translate('components.avatar.rules.scopeProjectUnavailable', 'project unavailable')
      : translate('components.avatar.rules.scopeProject', 'project: {{name}}', {
          name: projectName
        })
  }
  if (scope.kind === 'global' || scope.id === null) {
    return translate('components.avatar.rules.scopeGlobal', 'all projects')
  }
  const target = name ?? scope.id
  switch (scope.kind) {
    case 'repo':
      return translate('components.avatar.rules.scopeRepo', 'repo: {{name}}', { name: target })
    case 'workstream':
      return translate('components.avatar.rules.scopeWorkstream', 'workstream: {{name}}', {
        name: target
      })
    case 'bot':
      return translate('components.avatar.rules.scopeBot', 'bot: {{name}}', { name: target })
  }
}

function provenance(rule: AvatarRule): string {
  const day = formatDay(rule.confirmedAt ?? rule.createdAt)
  if (rule.state === 'proposed') {
    return translate('components.avatar.rules.suggested', 'Suggested {{day}}', { day })
  }
  return rule.createdBy === 'avatar'
    ? translate('components.avatar.rules.acceptedSuggestion', 'Accepted suggestion {{day}}', {
        day
      })
    : translate('components.avatar.rules.youSaid', 'You said this {{day}}', { day })
}

function RuleRowFrame({
  text,
  meta,
  scope,
  tag,
  detail = null,
  children
}: {
  text: string
  meta: string
  scope: string
  tag: string
  detail?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <li
      data-testid="avatar-rule-row"
      className="flex items-start gap-3 border-b border-border py-3 last:border-b-0"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-sm text-foreground">{text}</span>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>{meta}</span>
          <Badge
            variant="outline"
            className="max-w-full whitespace-normal wrap-anywhere"
            data-testid="avatar-rule-scope"
          >
            {scope}
          </Badge>
          <Badge variant="secondary" data-testid="avatar-rule-tag">
            {tag}
          </Badge>
        </div>
        {detail}
      </div>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </li>
  )
}

function AvatarRuleItem({
  rule,
  projectScopeNames
}: {
  rule: AvatarRule
  projectScopeNames: AvatarRulesResult['projectScopeNames']
}): React.JSX.Element {
  const scope = useScopeLabel(rule.scope, avatarRuleProjectName(rule.scope, projectScopeNames))
  const [pending, setPending] = useState(false)
  const proposedKinds = rule.coversKinds ?? []
  const [chosenKinds, setChosenKinds] = useState<AvatarCoverableKind[]>(proposedKinds)
  const [error, setError] = useState<string | null>(null)
  const run = (action: () => Promise<void>): void => {
    setPending(true)
    setError(null)
    void action()
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
      .finally(() => setPending(false))
  }
  const tag =
    rule.kind === 'action'
      ? translate('components.avatar.rules.enforced', 'Enforced by Quirky')
      : translate('components.avatar.rules.shown', 'Shown to the avatar')
  return (
    <RuleRowFrame
      text={rule.text}
      meta={provenance(rule)}
      scope={scope}
      tag={tag}
      detail={
        rule.kind === 'judgment' ? (
          rule.state === 'proposed' ? (
            <AvatarRuleCoveragePicker
              proposed={proposedKinds}
              chosen={chosenKinds}
              disabled={pending}
              onChange={setChosenKinds}
            />
          ) : (
            <AvatarRuleCoverage kinds={rule.coversKinds} />
          )
        ) : (
          <AvatarRuleFieldList rule={rule} />
        )
      }
    >
      {rule.state === 'proposed' ? (
        <>
          <Badge variant="outline" data-testid="avatar-rule-proposed">
            {translate('components.avatar.rules.proposed', 'Proposed')}
          </Badge>
          <Button
            size="xs"
            disabled={pending}
            onClick={() => {
              const coversKinds =
                rule.kind === 'judgment'
                  ? selectedRuleCoverage(proposedKinds, chosenKinds)
                  : undefined
              run(() =>
                confirmAvatarRule({
                  ruleId: rule.id,
                  ...(coversKinds === undefined ? {} : { coversKinds })
                })
              )
            }}
          >
            {translate('components.avatar.rules.confirm', 'Confirm')}
          </Button>
        </>
      ) : null}
      <Button
        variant="ghost"
        size="xs"
        disabled={pending}
        onClick={() => run(() => removeAvatarRule(rule.id))}
      >
        {translate('components.avatar.rules.remove', 'Remove')}
      </Button>
      {error ? (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      ) : null}
    </RuleRowFrame>
  )
}

function WorkstreamRuleItem({
  row
}: {
  row: Extract<AvatarRuleRow, { source: 'workstream' }>
}): React.JSX.Element {
  const scope = useScopeLabel({ kind: 'workstream', id: row.workstreamId })
  const action = useWorkstreamMutationAction(row.workstreamId)
  const day = formatDay(row.rule.createdAt)
  return (
    <RuleRowFrame
      text={row.rule.text}
      meta={translate('components.avatar.rules.youSaid', 'You said this {{day}}', { day })}
      scope={scope}
      tag={translate('components.avatar.rules.shownWithLiaison', 'Shown to the avatar and liaison')}
    >
      <Button
        variant="ghost"
        size="xs"
        disabled={action.pending}
        onClick={() => void action.run('ruleRemove', { id: row.workstreamId, ruleId: row.rule.id })}
      >
        {translate('components.avatar.rules.remove', 'Remove')}
      </Button>
      {action.error ? (
        <span role="alert" className="text-xs text-destructive">
          {action.error}
        </span>
      ) : null}
    </RuleRowFrame>
  )
}

function RulesCatalog({ result }: { result: AvatarRulesResult }): React.JSX.Element {
  const rows = avatarRuleRows(result)
  return rows.length === 0 ? (
    <p data-testid="avatar-rules-empty" className="text-sm text-muted-foreground">
      {translate(
        'components.avatar.rules.empty',
        'No rules yet. Tell the avatar "from now on…" or "always ask before…" and it shows up here.'
      )}
    </p>
  ) : (
    <ul className="flex flex-col">
      {rows.map((row) =>
        row.source === 'avatar' ? (
          <AvatarRuleItem
            key={row.rule.id}
            rule={row.rule}
            projectScopeNames={result.projectScopeNames}
          />
        ) : (
          <WorkstreamRuleItem key={`${row.workstreamId}:${row.rule.id}`} row={row} />
        )
      )}
    </ul>
  )
}

/** Every standing rule the avatar and your liaisons follow, with Confirm and Remove, above the fixed floor. */
export default function AvatarRulesView(): React.JSX.Element {
  const { rules, runtimeId, state } = useAvatarState({ detail: true })
  const back = (): void => {
    useAppStore.getState().setActiveView('terminal')
    openAvatarTab()
  }
  return (
    <div
      data-testid="avatar-rules-view"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-sleek"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-8 py-8">
        <div className="flex flex-col gap-2">
          <Button variant="ghost" size="xs" className="self-start" onClick={back}>
            <ArrowLeft className="size-3.5" aria-hidden />
            {translate('components.avatar.rules.back', 'Avatar')}
          </Button>
          <h1 className="text-lg font-semibold text-foreground">
            {translate('components.avatar.rules.title', 'Rules')}
          </h1>
          <p className="text-sm text-muted-foreground">
            {translate(
              'components.avatar.rules.description',
              'What the avatar and your workstream liaisons follow. Say "forget that rule" in chat or remove one here.'
            )}
          </p>
        </div>
        {rules.kind === 'pending' ? (
          <p role="status" className="text-sm text-muted-foreground">
            {translate('components.avatar.rules.loading', 'Loading rules…')}
          </p>
        ) : rules.kind === 'unsupported' ? (
          <p role="status" className="text-sm text-muted-foreground">
            {translate(
              'components.avatar.rules.unavailable',
              'Rules aren’t available on this connection.'
            )}
          </p>
        ) : rules.kind === 'failed' ? (
          <p role="alert" className="text-sm text-destructive">
            {translate(
              'components.avatar.rules.loadFailed',
              'Couldn’t load rules. Quirky will retry automatically.'
            )}
          </p>
        ) : (
          <RulesCatalog
            key={JSON.stringify([runtimeId, state?.session.sessionId])}
            result={rules.result}
          />
        )}
        <section
          data-testid="avatar-rules-floor"
          className="flex flex-col gap-1 rounded-md border border-border bg-card p-4"
        >
          <h2 className="text-xs font-semibold text-foreground">
            {translate('components.avatar.rules.floorTitle', 'Always comes to you (fixed)')}
          </h2>
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.avatar.rules.floorBody',
              "Destructive actions and Quirky's approval categories · anything outside the work you gave it · changes to a goal's scope or acceptance · anything irreversible"
            )}
          </p>
        </section>
      </div>
    </div>
  )
}
