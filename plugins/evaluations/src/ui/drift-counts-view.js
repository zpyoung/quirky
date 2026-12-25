import { invoke } from '@quirky/plugin-sdk/panel'
import { el } from './element.js'

/** Asks only when somebody presses the button, because an answer can read whole workspaces. */
export function driftCountsView({ t, values, state, explain }) {
  let question = 0
  let asking = false
  const answer = el('div', { class: 'drift-answer', 'aria-live': 'polite' })
  const button = el(
    'button',
    { type: 'button', 'data-focus': 'drift', onclick: check },
    t('drift.check')
  )
  const root = el('section', { 'aria-label': t('drift') }, el('h2', {}, t('drift')), answer, button)

  function wait(isAsking) {
    asking = isAsking
    // Disabled for real, the button would lose the keyboard focus.
    button.setAttribute('aria-disabled', String(isAsking))
  }

  const note = (text) => el('p', { class: 'muted' }, text)
  const say = (text) => answer.replaceChildren(note(text))

  function draw(counts) {
    if (!counts) {
      say(t('drift.unanswered'))
      return
    }
    const { asOfMs, complete, rules, true: confirmed, disputed, missed, unknown } = counts
    say(t('drift.checkedAt', { time: values.time(asOfMs), rules }))
    if (rules > 0) {
      answer.append(
        el('p', {}, t('drift.counts', { confirmed, disputed, missed, unknown })),
        note(t('drift.limit'))
      )
    } else if (complete) {
      answer.append(note(t('drift.noRules')))
    }
    if (!complete) {
      answer.append(note(t('drift.incomplete')))
    }
  }

  async function check() {
    if (asking) {
      return
    }
    const asked = (question += 1)
    wait(true)
    say(t('drift.checking'))
    try {
      const { counts } = await invoke('drift.read', { projectKey: state.projectKey })
      if (asked === question) {
        draw(counts)
      }
    } catch (error) {
      if (asked === question) {
        draw(null)
        if (String(error).includes('scope_denied')) {
          explain(error)
        }
      }
    } finally {
      if (asked === question) {
        wait(false)
      }
    }
  }

  function reset() {
    question += 1
    wait(false)
    say(t('drift.about'))
  }
  reset()
  return { root, reset }
}
