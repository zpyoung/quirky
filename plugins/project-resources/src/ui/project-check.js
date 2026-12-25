import { invoke } from '@quirky/plugin-sdk/panel'
import { outcomeOf } from './health-description.js'
import { refusalMessage } from './refusal-messages.js'

/** Checks everything in the project, a page at a time, and leads to what needs someone. */
export function createProjectCheck(panel, { take, render, afterChecks }) {
  const { t, state, read } = panel
  const starter = document.querySelector('#check-all')
  const attention = document.querySelector('#attention')
  const status = document.querySelector('#check-status')
  /** `{key}` of the check that runs now. Another project or a second press ends it. */
  let current = null

  function show() {
    starter.hidden = !state.key
    starter.textContent = t(current ? 'Stop checking' : 'Check all')
    attention.hidden = !state.key || (state.attentionCount === 0 && !state.attention)
    attention.textContent = t('Needs attention ({count})', { count: state.attentionCount })
    attention.setAttribute('aria-pressed', String(state.attention))
  }

  /** Beside the messages about single changes, so neither of them hides the other. */
  function report(text) {
    status.textContent = text
    status.hidden = !text
  }

  /** Says how many of each there are, so nothing that wasn't checked goes unmentioned. */
  function summary({ counts, done, total }, ending) {
    const { fine, attention: wrong, unanswered, never } = counts
    return [
      ending ? t(ending) : null,
      t('Checked {done} of {total}.', { done: done - unanswered - never, total }),
      wrong > 0 ? t('Needs attention: {count}.', { count: wrong }) : null,
      unanswered > 0 ? t("Couldn't be checked now: {count}.", { count: unanswered }) : null,
      never > 0 ? t("Can't be checked: {count}.", { count: never }) : null,
      fine > 0 && fine === total ? t('Nothing needs attention.') : null
    ]
      .filter(Boolean)
      .join(' ')
  }

  async function run(check) {
    const progress = {
      counts: { fine: 0, attention: 0, unanswered: 0, never: 0 },
      done: 0,
      total: 0
    }
    const isCurrent = () => current === check && state.key === check.key
    let cursor = null
    let problem = null
    do {
      const result = await invoke('resources.refresh', {
        projectKey: check.key,
        ...(cursor ? { cursor } : {})
      }).catch(() => null)
      if (state.key !== check.key || (current !== check && current !== null)) {
        return
      }
      if (!result?.ok) {
        problem = t(result ? refusalMessage(result.code) : panel.unreachable)
        break
      }
      const { states, nextCursor, total } = result.value
      for (const found of states) {
        progress.counts[outcomeOf(found.health ?? found, found.checked)] += 1
        take(found)
      }
      progress.done += states.length
      progress.total = total
      cursor = nextCursor
      render()
      if (isCurrent()) {
        report(t('Checking… {done} of {total}', progress))
      }
    } while (cursor && isCurrent())
    if (current === check) {
      current = null
    }
    show()
    if (problem && progress.done === 0) {
      report(problem)
      return
    }
    report(
      summary(
        progress,
        problem ? 'The check ended early.' : cursor ? 'The check was stopped.' : null
      )
    )
    // The count and the list of what needs someone changed with it.
    await read()
  }

  function toggle() {
    if (current) {
      current = null
      report('')
      show()
      return
    }
    const check = { key: state.key }
    current = check
    show()
    report(t('Checking…'))
    void afterChecks(() => (current === check && state.key === check.key ? run(check) : undefined))
  }

  starter.addEventListener('click', toggle)
  attention.addEventListener('click', () => panel.showAttention(!state.attention))

  return {
    show,
    /** Ends the check when the panel shows another project or none. */
    leave() {
      current = null
      report('')
    }
  }
}
