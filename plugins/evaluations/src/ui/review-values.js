import { el } from './element.js'

export const identifier = (value) => el('span', { class: 'identifier' }, value)
export const prose = (value) => el('span', { class: 'prose' }, value)

export const placeOf = ({ path, line }) => (line === null ? path : `${path}:${line}`)
export const reasonText = ({ t, has }, group, reason) =>
  has(`${group}.${reason}`) ? t(`${group}.${reason}`) : reason

/** Always with its denominator, because a share of nothing isn't zero. */
export function shareText({ t, language }, { count, of }) {
  return of === 0
    ? t('noneMeasured')
    : `${count}/${of} (${new Intl.NumberFormat(language, { style: 'percent' }).format(count / of)})`
}

export const untilDecided = ({ t }, value, show) =>
  value === null ? t('hiddenUntilDecided') : show(value)

export function endings(context, { completed, planned, incomplete, notRun = 0 }) {
  const { t } = context
  return [
    `${completed}/${planned}`,
    ...incomplete.map(({ reason, count }) => `${reasonText(context, 'ending', reason)}: ${count}`),
    ...(notRun > 0 ? [`${t('notRun')}: ${notRun}`] : [])
  ].join(' · ')
}
