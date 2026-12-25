import type { ResourceViewDisplay } from '../../packages/plugin-sdk/resource-view-composition'
import type { ResourceViewSourceReading } from '../../packages/plugin-sdk/resource-views'
import type { ResourceViewRow, ResourceViewTrouble } from './resource-view-client'
import type {
  OpenedResourceView,
  ResourceViewChangeAnswer,
  ResourceViewDecisionAnswer,
  ResourceViewOpenAnswer
} from './resource-view-review'

type Translate = (key: string, fallback: string, options?: Record<string, unknown>) => string

export const resourceViewWords = (t: Translate): ResourceViewDisplay['words'] => ({
  missing: t('components.pluginTab.resourceView.value.missing', 'Not available'),
  sample: t('components.pluginTab.resourceView.value.sample', 'Sample'),
  yes: t('components.pluginTab.resourceView.value.yes', 'Yes'),
  no: t('components.pluginTab.resourceView.value.no', 'No'),
  hiddenRows: (count) =>
    t('components.pluginTab.resourceView.value.hiddenRows', 'Rows not shown: {{count}}', { count })
})

export function describeViewTrouble({ reason }: ResourceViewTrouble, t: Translate): string {
  switch (reason) {
    case 'unsupported_host':
      return t(
        'components.pluginTab.resourceView.trouble.unsupportedHost',
        'Update Quirky on the computer to use saved views.'
      )
    case 'unsupported_client':
      return t(
        'components.pluginTab.resourceView.trouble.unsupportedClient',
        'Update Quirky on this device to show this view.'
      )
    case 'unreachable':
      return t(
        'components.pluginTab.resourceView.trouble.unreachable',
        'Can’t check this with the computer right now, so nothing is shown.'
      )
  }
}

/** Why there is no view to show. */
export function describeUnavailableView(
  { reason }: Extract<ResourceViewOpenAnswer, { status: 'unavailable' }>,
  t: Translate
): string {
  return reason === 'missing'
    ? t(
        'components.pluginTab.resourceView.unavailable.missing',
        'This view isn’t available any more. It was removed, declined or never saved.'
      )
    : storageTrouble(t)
}

const storageTrouble = (t: Translate) =>
  t(
    'components.pluginTab.resourceView.unavailable.storage',
    'The computer can’t read or write its saved views right now.'
  )

function sourceNotice(
  { state, reason, withheld }: ResourceViewSourceReading,
  isSample: boolean,
  t: Translate
): string | null {
  switch (reason) {
    case null:
      break
    case 'not_permitted':
      return t(
        'components.pluginTab.resourceView.source.notPermitted',
        'Not permitted, so nothing from it is shown.'
      )
    case 'not_enabled':
      return t(
        'components.pluginTab.resourceView.source.notEnabled',
        'A plugin that it needs is off, so nothing from it is shown.'
      )
    case 'missing':
    case 'not_provided':
      return t('components.pluginTab.resourceView.source.missing', 'It doesn’t exist any more.')
    case 'unsupported_client':
    case 'unsupported_version':
    case 'replaced':
      return t(
        'components.pluginTab.resourceView.source.changed',
        'The plugin that provides it changed, and this view doesn’t fit it any more.'
      )
    case 'provider_failed':
    case 'wrong_host':
      return t(
        'components.pluginTab.resourceView.source.failed',
        'It can’t be read right now, so nothing from it is shown.'
      )
  }
  if (withheld.length > 0) {
    return t(
      'components.pluginTab.resourceView.source.withheld',
      'Not permitted any more: {{fields}}',
      { fields: withheld.join(', ') }
    )
  }
  return state === 'stale' && !isSample
    ? t('components.pluginTab.resourceView.source.stale', 'This may be out of date.')
    : null
}

export type ViewSourceRow = {
  id: string
  name: string
  fields: string
  readAt: string | null
  notice: string | null
}

/** Every resource that a view uses, and exactly which parts of it. */
export function describeViewSources(
  { sources, isSample }: Pick<OpenedResourceView, 'sources' | 'isSample'>,
  time: (at: number) => string,
  t: Translate
): ViewSourceRow[] {
  return sources.map((source) => {
    const { id, provider, type, key, fields, withheld, observedAt } = source
    return {
      id,
      name: `${provider} · ${type} · ${key}`,
      fields: t('components.pluginTab.resourceView.source.fields', 'Reads {{fields}}', {
        fields: [...fields, ...withheld].join(', ')
      }),
      readAt:
        observedAt === null
          ? null
          : t('components.pluginTab.liveRun.readAt', 'Read at {{time}}', {
              time: time(observedAt)
            }),
      notice: sourceNotice(source, isSample, t)
    }
  })
}

/** Where the view came from and whether anything of it is kept. */
export function describeViewStatus(
  { review, revision, pluginName }: OpenedResourceView,
  t: Translate
): string {
  if (!review) {
    return t(
      'components.pluginTab.resourceView.status.saved',
      'Saved view, version {{revision}}, proposed through {{plugin}}',
      { revision, plugin: pluginName }
    )
  }
  return review.revises === null
    ? t(
        'components.pluginTab.resourceView.status.waiting',
        'Preview proposed through {{plugin}}. Nothing is saved yet.',
        { plugin: pluginName }
      )
    : t(
        'components.pluginTab.resourceView.status.waitingChange',
        'Preview proposed through {{plugin}}. It would replace version {{revision}}.',
        { plugin: pluginName, revision: review.revises }
      )
}

export function describeViewEntry(
  { entry: { revision, pluginName }, proposal }: ResourceViewRow,
  t: Translate
): string {
  const state = proposal
    ? t('components.pluginTab.resourceView.entry.waiting', 'Waiting for your review')
    : t('components.pluginTab.resourceView.entry.version', 'Version {{revision}}', { revision })
  return `${state} · ${pluginName}`
}

export function describeViewDecision(
  answer: ResourceViewDecisionAnswer | ResourceViewChangeAnswer | ResourceViewTrouble,
  t: Translate
): string {
  switch (answer.status) {
    case 'saved':
      return t('components.pluginTab.resourceView.done.saved', 'Saved for this project.')
    case 'declined':
      return t('components.pluginTab.resourceView.done.declined', 'Declined. Nothing was saved.')
    case 'removed':
      return t(
        'components.pluginTab.resourceView.done.removed',
        'Removed. Its runs, chat and plugins are unchanged.'
      )
    case 'restored':
      return t('components.pluginTab.resourceView.done.restored', 'The earlier version is back.')
    case 'trouble':
      return answer.reason === 'unreachable'
        ? t(
            'components.pluginTab.resourceView.failed.unreachable',
            'The computer didn’t answer. Check the view before you try again.'
          )
        : describeViewTrouble(answer, t)
    case 'refused':
      return refusal(answer.reason, t)
  }
}

function refusal(
  reason: Extract<
    ResourceViewDecisionAnswer | ResourceViewChangeAnswer,
    { status: 'refused' }
  >['reason'],
  t: Translate
): string {
  switch (reason) {
    case 'gone':
      return t('components.pluginTab.resourceView.failed.gone', 'It isn’t there any more.')
    case 'stale_review':
    case 'changed':
      return t(
        'components.pluginTab.resourceView.failed.changed',
        'It changed since you opened it. Look at it again, then decide.'
      )
    case 'not_permitted':
      return t(
        'components.pluginTab.resourceView.failed.notPermitted',
        'Something that it uses isn’t permitted, so it can’t be saved.'
      )
    case 'too_many_views':
      return t(
        'components.pluginTab.resourceView.failed.tooMany',
        'This project has the most views it can keep. Remove one first.'
      )
    case 'storage_unavailable':
      return storageTrouble(t)
  }
}
