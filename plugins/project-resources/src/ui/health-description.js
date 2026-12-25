const PROBLEMS = {
  changed: 'This changed after it was saved.',
  'changed/lines': 'These lines changed after they were saved.',
  'changed/lines_gone': 'The file now ends before these lines.',
  'changed/branch': 'Another branch is checked out, and this is different there.',
  'changed/rewritten':
    'This was written again after it was saved. Check that it is still the right one.',
  'changed/replaced': 'Something else is there now.',
  missing: "This isn't there any more.",
  'missing/workspace': 'Its checkout was removed.',
  'missing/branch': "This isn't on the branch that is checked out now.",
  'missing/moved': 'This was renamed to {path}, which is already saved here.',
  inaccessible: "This can't be reached from here.",
  'inaccessible/outside': 'This path now leads outside its checkout.',
  'inaccessible/remote': 'Its checkout is on another computer.',
  'inaccessible/provider_off':
    'The plugin this belongs to is off or has no access to this project.',
  superseded: 'This was replaced by something newer.',
  'superseded/named': 'This was replaced by “{name}”.',
  ambiguous: 'More than one checkout has this. Choose which one to open.',
  offline: "Its disk isn't connected or didn't answer.",
  'unknown/no_answer': "This couldn't be checked, because nothing answered.",
  'unknown/unsupported': "This can't be opened from here.",
  'unknown/too_large': 'This file is too large to compare its lines.',
  'unknown/secret': "This file may hold secrets, so its lines aren't compared."
}

/** A checkout on another computer is out of reach, but nothing is wrong with it. */
export const needsAttention = ({ state, reason }) =>
  ['changed', 'missing', 'superseded'].includes(state) ||
  (state === 'inaccessible' && reason !== 'remote')

const CANT_CHECK = ['not_checkable', 'unsupported', 'too_large', 'secret']

/**
 * How a resource counts in the result of a whole check. Every one counts somewhere. When it isn't
 * `checked`, its state is from an earlier check and says nothing about now.
 */
export function outcomeOf({ state, reason }, checked) {
  if (CANT_CHECK.includes(reason)) {
    return 'never'
  }
  if (!checked) {
    return 'unanswered'
  }
  return needsAttention({ state, reason }) ? 'attention' : 'fine'
}

/** Nothing can be opened where something else is, or where nothing answers. */
export const isOpenable = ({ state, reason }) =>
  !['missing', 'offline', 'inaccessible'].includes(state) &&
  !['replaced', 'unsupported', 'too_large', 'secret'].includes(reason)

/** What is wrong with a checked source, or null when nothing is. */
export function healthProblem({ state, reason, successor }, t, movedTo = null) {
  if (state === 'superseded' && successor) {
    return t(PROBLEMS['superseded/named'], { name: successor.name })
  }
  if (reason === 'moved' && movedTo === null) {
    return t(PROBLEMS[state])
  }
  const problem = PROBLEMS[`${state}/${reason}`] ?? PROBLEMS[state]
  return problem ? t(problem, { path: movedTo }) : null
}

/** A digest is only shown to be told apart from another one. */
export const shortRevision = (revision) =>
  /^[0-9a-f]{40,}$/.test(revision) ? revision.slice(0, 12) : revision

/** When it was checked and what was compared, so nobody has to trust an old answer. */
export function checkedNote({ state, reason, coverage, observedRevision, checkedAt }, saved, view) {
  const { t, language } = view
  if (checkedAt === null) {
    return null
  }
  const time = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  const compared = needsAttention({ state }) && saved && observedRevision
  return [
    reason === 'followed' ? t('It was renamed, so this points to its new place.') : null,
    state === 'current' && coverage === 'revision' ? t('Same as when it was saved.') : null,
    state === 'current' && coverage === 'presence' ? t('Still there.') : null,
    compared && saved !== observedRevision
      ? t('Saved with {saved}, now {now}.', {
          saved: shortRevision(saved),
          now: shortRevision(observedRevision)
        })
      : null,
    t('Checked {time}', { time: time.format(checkedAt) })
  ]
    .filter(Boolean)
    .join(' ')
}

/** What each repair is called. Nothing is done until the user has seen what it affects. */
export function repairLabel(repair, { reason }, { source }) {
  switch (repair) {
    case 'accept':
      if (reason === 'lines_gone') {
        return 'Keep the whole file'
      }
      return source.lines ? 'Use the current lines' : 'Accept what is there now'
    case 'follow':
      return 'Use its new place'
    case 'successor':
      return 'Use what replaced it'
    case 'any_checkout':
      return 'Use any checkout'
    case 'choose':
      return 'Choose again'
    default:
      return 'Check again'
  }
}
