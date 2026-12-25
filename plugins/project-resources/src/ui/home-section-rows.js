import { button, element } from './panel-element.js'

const WORKSTREAM_STATES = { active: 'Active', stopped: 'Stopped' }
const SESSION_STATES = {
  active: 'Working',
  idle: 'Idle',
  waiting: 'Waiting for you',
  unknown: "Couldn't check this now"
}
/** Finished only says that it ended. What was proven about it is a line of its own. */
const RUN_STATES = { running: 'Running', completed: 'Finished', stopped: 'Stopped' }

const facts = (...parts) => element('p', { class: 'meta' }, parts.filter(Boolean).join(' · '))

/** What was proven, and since when it only says how things were. */
function verificationNote({ verification }, checkedAt, { t, at }) {
  if (!verification) {
    return null
  }
  const { state, verified, required, validUntil } = verification
  const line = (text, values) =>
    element('p', { class: 'meta', 'data-verification': state }, t(text, values))
  if (state === 'unknown') {
    return line("Whether it was verified couldn't be checked.")
  }
  if (validUntil <= Date.now()) {
    return element(
      'p',
      { class: 'meta', 'data-verification': 'past' },
      t(
        'Its verification was last checked {time} and may have changed since. Refresh to check it.',
        {
          time: at(checkedAt)
        }
      )
    )
  }
  return state === 'verified'
    ? line('Verified: {verified} of {required} required stages have proof.', { verified, required })
    : line('Not verified: {verified} of {required} required stages have proof.', {
        verified,
        required
      })
}

const rowsOf = {
  workstreams: ({ id, name, status, updatedAt }, _checkedAt, { t, at, opener }) => [
    opener('workstream', id, name),
    facts(
      t(WORKSTREAM_STATES[status]),
      updatedAt === null ? null : t('Changed {time}', { time: at(updatedAt) })
    )
  ],
  sessions: ({ id, title, agent, workspaceName, state }, _checkedAt, { t, opener }) => [
    opener('session', id, title),
    facts(t(SESSION_STATES[state]), agent, workspaceName)
  ],
  decisions: ({ id, title, from, since }, _checkedAt, { t, at, opener }) => [
    opener('decision', id, title),
    facts(from, t('Waiting since {time}', { time: at(since) }))
  ],
  runs(run, checkedAt, view) {
    const { id, name, status, startedAt, finishedAt, outputs, outputCount } = run
    const { t, at, opener } = view
    return [
      opener('run', id, name),
      facts(
        t(RUN_STATES[status]),
        t('Started {time}', { time: at(startedAt) }),
        finishedAt === null ? null : t('Ended {time}', { time: at(finishedAt) })
      ),
      outputCount === 0
        ? null
        : element(
            'p',
            { class: 'meta', 'data-outputs': '' },
            t('Outputs created: {count}', { count: outputCount }),
            ...outputs.flatMap((output) => [' ', opener('output', output.id, output.name)])
          ),
      verificationNote(run, checkedAt, view)
    ]
  }
}

/** One item of an owner, whose name opens it on the surface that can act on it. */
export function sectionRow(section, item, checkedAt, { t, at, canEdit, open }) {
  const opener = (kind, id, name) =>
    canEdit
      ? button(name, `${kind}:${id}`, () => open(section, kind, id), {
          class: 'quiet result',
          'aria-label': t('Open {name}', { name })
        })
      : element('strong', {}, name)
  return element(
    'li',
    { 'data-item': item.id },
    element('div', { class: 'about' }, ...rowsOf[section](item, checkedAt, { t, at, opener }))
  )
}
