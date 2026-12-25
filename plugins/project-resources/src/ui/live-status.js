import { element } from './panel-element.js'

const OFF = "Its plugin is off or doesn't share this here."
const TOO_NEW = "This version can't be shown here. Update Quirky or the plugin it comes from."
const NOT_READ = "Couldn't read this now."
/** The host never says which grant went away, so these don't guess. */
const REASONS = {
  missing: "This isn't there any more.",
  view_missing: "This view was removed or isn't shared here.",
  replaced: 'Something else is there now.',
  revoked: OFF,
  not_permitted: OFF,
  not_enabled: OFF,
  not_provided: OFF,
  unsupported_version: TOO_NEW,
  unsupported_client: TOO_NEW
}
export const reasonText = (reason) => REASONS[reason] ?? NOT_READ

export function phaseText({ phase, reason, view }, isOn) {
  switch (phase) {
    case 'loading':
      return 'Checking…'
    case 'live':
      return 'Live'
    case 'stale':
      return "Its source couldn't confirm this. It may be out of date."
    case 'reconnecting':
      return view
        ? 'Reconnecting. This may be out of date.'
        : "Couldn't read this now. Trying again."
    case 'once':
      return isOn
        ? "This can't update by itself now. Refresh to check it again."
        : 'Updates are off. Refresh to check it again.'
    case 'expired':
      return 'This was read too long ago to show. Refresh to read it again.'
    case 'unavailable':
      return reasonText(reason)
    default:
      return NOT_READ
  }
}

const PARTS = { run: 'Run', cost: 'Costs', verification: 'Checks' }
const GAPS = {
  stale: '{part}: may be out of date',
  withheld: '{part}: not shared here',
  missing: '{part}: nothing recorded',
  unavailable: "{part}: couldn't be read"
}
const partOf = (path) => Object.keys(PARTS).find((part) => path.split('.')[0] === part)
const listOf = (value) => (Array.isArray(value) ? value : [])
const sourcesOf = ({ records }) => listOf(records.get('summary')?.sources)

const nameOfPart = (id, t) => (Object.hasOwn(PARTS, id) ? t(PARTS[id]) : id)

const note = (name, text) => element('p', { class: 'meta', [`data-${name}`]: '' }, text)

/** The revision of every part that was read, as its own plugin counts them. */
export function revisionNote(views, { t }) {
  const texts = views.flatMap((view) =>
    sourcesOf(view)
      .filter(({ revision }) => typeof revision === 'number')
      .map(({ id, revision }) => `${nameOfPart(id, t)} ${revision}`)
  )
  return texts.length > 0
    ? note(
        'revision',
        t('Source revisions: {revisions}', { revisions: [...new Set(texts)].join(' · ') })
      )
    : null
}

/** Everything that the answer left out, and why when the source says so. */
export function coverageNotes(view, { t, language }) {
  const sources = sourcesOf(view).filter(({ state }) => Object.hasOwn(GAPS, state))
  const explained = new Set(sources.map(({ id }) => id))
  const others = view.coverage.missing.filter((path) => !explained.has(partOf(path)))
  return [
    ...sources.map(({ id, state }) =>
      note('coverage', t(GAPS[state], { part: nameOfPart(id, t) }))
    ),
    others.length > 0
      ? note(
          'coverage',
          t('Missing here: {fields}', {
            fields: new Intl.ListFormat(language).format(others)
          })
        )
      : null
  ]
}

/** Which revision of a view this is, and what each source left out for this reader. */
export function viewNotes({ revision, sources }, { t, at, language }) {
  const notes = sources.flatMap(({ type, state, reason, observedAt, withheld }) => [
    state === 'unavailable'
      ? note('coverage', `${type}: ${t(reasonText(reason))}`)
      : note(
          // The compact layout leaves out what only says where it came from.
          state === 'stale' ? 'coverage' : 'source',
          [
            type,
            observedAt === null ? null : t('Read from its source {time}', { time: at(observedAt) }),
            state === 'stale' ? t('May be out of date') : null
          ]
            .filter(Boolean)
            .join(' · ')
        ),
    withheld.length > 0
      ? note(
          'coverage',
          t('Not shared here: {fields}', {
            fields: new Intl.ListFormat(language).format(withheld)
          })
        )
      : null
  ])
  return [note('version', t('View version {revision}', { revision })), ...notes]
}
