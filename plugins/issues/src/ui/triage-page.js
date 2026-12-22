import { button, empty, group, heading, issueRow, note, t, title } from './controls.js'

export async function triagePage({ call, save, open }) {
  const data = await call('triage')
  return [
    group(
      'bar',
      title(t('Needs triage')),
      button(t('Mark seen'), () => save('seen', {}))
    ),
    data.items.length
      ? group(
          'list',
          data.items.map(({ issue, stale, duplicateHint }) =>
            issueRow(
              issue,
              open,
              [
                stale ? t('Stale') : '',
                ...duplicateHint.map((d) => t('Possible duplicate of {id}', { id: d.id }))
              ]
                .filter(Boolean)
                .join(' · ')
            )
          )
        )
      : empty(t('Triage is clear.')),
    heading(t('Changed by agents')),
    data.changedByAgents.length
      ? group(
          'list',
          data.changedByAgents.map(({ issue, activity }) => issueRow(issue, open, t(activity.type)))
        )
      : note(t('No unseen changes.'))
  ]
}
