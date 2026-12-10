import { ChevronDown } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { selectListedWorkstreams } from '@/fork-workstreams/one-off-run-selectors'
import type { AvatarRule, RuleScope } from '../../../../../shared/avatar/avatar-types'

const SPECIFICITY: Record<RuleScope['kind'], number> = {
  global: 0,
  project: 1,
  repo: 2,
  workstream: 3,
  bot: 4
}

const scopeKey = (scope: RuleScope): string => `${scope.kind}:${scope.id ?? ''}`

function useScopeNames(): {
  repo: (id: string) => string | undefined
  workstream: (id: string) => string | undefined
  repos: { id: string; name: string }[]
  workstreams: { id: string; name: string }[]
} {
  const repos = useAppStore((state) => state.repos)
  const workstreamsById = useAppStore((state) => state.workstreamsById)
  const repoList = repos.map((repo) => ({ id: repo.id, name: repo.displayName }))
  const workstreamList = Object.values(workstreamsById ?? {})
    .filter((workstream) => workstream.archivedAt === null)
    .map((workstream) => ({ id: workstream.id, name: workstream.name }))
  const pickableWorkstreams = selectListedWorkstreams({ workstreamsById }).map((workstream) => ({
    id: workstream.id,
    name: workstream.name
  }))
  return {
    repo: (id) => repoList.find((repo) => repo.id === id)?.name,
    workstream: (id) => workstreamList.find((workstream) => workstream.id === id)?.name,
    repos: repoList,
    workstreams: pickableWorkstreams
  }
}

function scopeLabel(scope: RuleScope, names: ReturnType<typeof useScopeNames>): string {
  const id = scope.id ?? ''
  switch (scope.kind) {
    case 'global':
      return translate('components.avatar.blocks.scope.global', 'all projects')
    case 'project':
      return translate('components.avatar.blocks.scope.project', 'project: {{name}}', { name: id })
    case 'repo':
      return translate('components.avatar.blocks.scope.repo', 'repo: {{name}}', {
        name: names.repo(id) ?? id
      })
    case 'workstream':
      return translate('components.avatar.blocks.scope.workstream', 'workstream: {{name}}', {
        name: names.workstream(id) ?? id
      })
    case 'bot':
      return translate('components.avatar.blocks.scope.bot', 'bot: {{name}}', {
        name: id
      })
  }
}

/**
 * A rule's scope as a chip. With `onNarrow`, it opens a list of the rule's scope and the narrower
 * repos and workstreams this window knows, because confirming a rule may only narrow it.
 */
export function AvatarRuleScopeChip({
  rule,
  disabled = false,
  onNarrow
}: {
  rule: Pick<AvatarRule, 'scope'>
  disabled?: boolean
  onNarrow?: (scope: RuleScope) => void
}): React.JSX.Element {
  const names = useScopeNames()
  const label = translate('components.avatar.blocks.scope.chip', 'Scope: {{scope}}', {
    scope: scopeLabel(rule.scope, names)
  })
  if (onNarrow === undefined) {
    return (
      <Badge variant="outline" data-testid="avatar-rule-scope">
        {label}
      </Badge>
    )
  }
  const current = SPECIFICITY[rule.scope.kind]
  const choices: RuleScope[] = [
    rule.scope,
    ...(current < SPECIFICITY.repo
      ? names.repos.map((repo): RuleScope => ({ kind: 'repo', id: repo.id }))
      : []),
    ...(current < SPECIFICITY.workstream
      ? names.workstreams.map((workstream): RuleScope => ({
          kind: 'workstream',
          id: workstream.id
        }))
      : [])
  ]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          data-testid="avatar-rule-scope"
          title={translate('components.avatar.blocks.scope.change', 'Change scope')}
          className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50"
        >
          {label}
          <ChevronDown aria-hidden="true" className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>
          {translate('components.avatar.blocks.scope.narrow', 'Applies to')}
        </DropdownMenuLabel>
        <div className="scrollbar-sleek max-h-72 overflow-auto">
          <DropdownMenuRadioGroup
            value={scopeKey(rule.scope)}
            onValueChange={(value) => {
              const chosen = choices.find((choice) => scopeKey(choice) === value)
              if (chosen && value !== scopeKey(rule.scope)) {
                onNarrow(chosen)
              }
            }}
          >
            {choices.map((choice) => (
              <DropdownMenuRadioItem key={scopeKey(choice)} value={scopeKey(choice)}>
                {scopeLabel(choice, names)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** "Enforced by Quirky" for an action rule, "Shown to the avatar" for a judgment rule. */
export function AvatarRuleKindTag({ kind }: { kind: AvatarRule['kind'] }): React.JSX.Element {
  return (
    <Badge variant="secondary" data-testid="avatar-rule-kind">
      {kind === 'action'
        ? translate('components.avatar.blocks.rule.enforced', 'Enforced by Quirky')
        : translate('components.avatar.blocks.rule.shown', 'Shown to the avatar')}
    </Badge>
  )
}
