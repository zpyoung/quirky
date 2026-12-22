import {
  REVIEW_REFRESH_FLOORS,
  normalizeReviewRefreshFloor
} from '../../../../shared/review-refresh-policy'
import { normalizeSourceControlGroupOrder } from '../../../../shared/source-control-group-order'
import type {
  JiraIssueKeyCasing,
  SourceControlGroupOrder
} from '../../../../shared/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { catalogEntry } from './settings-search-catalog'
import { segmentedRow } from './settings-row-schema'

export const JiraIssueKeyCasingRow = segmentedRow<JiraIssueKeyCasing>({
  copy: () =>
    catalogEntry('auto.components.settings.GitPane.', {
      title: ['jiraIssueKeyCasingTitle', 'Jira Key Casing'],
      description: [
        'jiraIssueKeyCasingDescription',
        'Casing of the Jira issue key in the workspace and branch names Quirky suggests for new Jira-linked workspaces, such as PROJ-123-fix-login instead of proj-123-fix-login. Existing workspaces and names you type are never changed.'
      ],
      extraKeywords: ['jira', 'issue key', 'branch naming', 'uppercase', 'lowercase']
    }),
  read: (settings) => (settings.jiraIssueKeyCasing === 'preserve' ? 'preserve' : 'lowercase'),
  write: (jiraIssueKeyCasing) => ({ jiraIssueKeyCasing }),
  className: 'max-w-none',
  size: 'sm',
  alignTop: true,
  options: () => [
    {
      value: 'lowercase',
      label: translate('auto.components.settings.GitPane.jiraIssueKeyCasingLowercase', 'Lowercase')
    },
    {
      value: 'preserve',
      label: translate(
        'auto.components.settings.GitPane.jiraIssueKeyCasingPreserve',
        'Uppercase key'
      )
    }
  ]
})

export const SourceControlGroupOrderRow = segmentedRow<SourceControlGroupOrder>({
  copy: () =>
    catalogEntry('auto.components.settings.GitPane.', {
      title: ['sourceControlGroupOrderTitle', 'Source Control Group Order'],
      description: [
        'sourceControlGroupOrderDescription',
        'Choose whether Staged Changes or Changes appear first in Source Control.'
      ],
      extraKeywords: [
        'group order',
        'changes first',
        'staged first',
        'untracked first',
        'source control',
        'git changes'
      ]
    }),
  read: (settings) => normalizeSourceControlGroupOrder(settings.sourceControlGroupOrder),
  write: (sourceControlGroupOrder) => ({ sourceControlGroupOrder }),
  className: 'max-w-none',
  size: 'sm',
  alignTop: true,
  options: () => [
    {
      value: 'changes-first',
      label: translate('auto.components.settings.GitPane.changesFirst', 'Changes first')
    },
    {
      value: 'staged-first',
      label: translate('auto.components.settings.GitPane.stagedFirst', 'Staged first')
    }
  ]
})

export const CompareAgainstUpstreamRow = segmentedRow<'repository-default' | 'branch-upstream'>({
  copy: () =>
    catalogEntry('auto.components.settings.GitPane.', {
      title: ['compareAgainstUpstreamTitle', 'Default Compare Base'],
      description: [
        'compareAgainstUpstreamDescription',
        "Choose which base Source Control uses by default for committed-change comparisons. Branch upstream follows the current branch automatically and falls back to the repository default branch when no upstream exists. You can still change the compare base per worktree from that worktree's Git panel. Pull Request and rebase targets don't change."
      ],
      extraKeywords: [
        'compare base',
        'default compare base',
        'default branch',
        'repository default',
        'branch upstream',
        'current branch',
        'upstream',
        'local changes',
        'origin/master',
        'committed changes',
        'diff base',
        'source control'
      ]
    }),
  read: (settings) =>
    settings.sourceControlCompareAgainstUpstream ? 'branch-upstream' : 'repository-default',
  write: (base) => ({ sourceControlCompareAgainstUpstream: base === 'branch-upstream' }),
  className: 'max-w-none',
  size: 'sm',
  alignTop: true,
  options: () => [
    {
      value: 'repository-default',
      label: translate(
        'auto.components.settings.GitPane.compareBaseRepositoryDefault',
        'Repository default'
      )
    },
    {
      value: 'branch-upstream',
      label: translate(
        'auto.components.settings.GitPane.compareBaseBranchUpstream',
        'Branch upstream'
      )
    }
  ]
})

const reviewRefreshCadenceCopy = {
  title: 'Pull request refresh cadence',
  description:
    'Set the minimum time between automatic review and checks updates. Manual refresh is unchanged.'
}

export const ReviewRefreshCadenceRow = segmentedRow({
  copy: () => reviewRefreshCadenceCopy,
  read: (settings) => normalizeReviewRefreshFloor(settings.reviewRefreshFloorMinutes),
  write: (reviewRefreshFloorMinutes) => ({ reviewRefreshFloorMinutes }),
  size: 'sm',
  options: () =>
    REVIEW_REFRESH_FLOORS.map((value) => ({ value, label: value ? `${value} min` : 'Adaptive' }))
})
