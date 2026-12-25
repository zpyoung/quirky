import { button, element, field, group, note, t } from './controls.js'
import { startReason } from './start-review.js'

/** The pipeline to start, read a page at a time from the host, for the chosen workspace. */
export function pipelineChoice({ call, perform, message }, changed, without) {
  const listed = new Map()
  let blocked = new Set()
  let cursor
  let workspace
  let asked = 0
  const picker = field('definition', t('Pipeline'), '', { choices: [] })
  const select = picker.querySelector('select')
  select.addEventListener('change', changed)
  const status = note(t('Loading pipelines…'))
  const more = button(t('More pipelines'), () =>
    perform(async () => {
      if (await read(cursor)) {
        select.focus()
        message(t('{count} pipelines listed.', { count: select.options.length }))
      }
    })
  )
  const actions = group('actions', more)
  picker.hidden = actions.hidden = true
  const node = group('stack', status, picker, actions)

  const runnable = () => [...listed.values()].filter(({ id }) => !blocked.has(id))

  /** Reads one page; false when it failed or a newer read has taken over. */
  async function read(after) {
    const request = ++asked
    let page
    try {
      page = await call('pipeline.list', { cursor: after, workspace })
    } catch {
      page = { available: false, reason: 'unavailable' }
    }
    if (request !== asked) {
      return false
    }
    if (page.available === false) {
      const reason = startReason('quirky.pipelines', page.reason)
      if (listed.size) {
        message(t('Pipelines unavailable. {reason}', { reason }), true)
      } else {
        status.hidden = true
        without(reason)
      }
      return false
    }
    // a first page replaces the list, so a removed or edited pipeline doesn't linger.
    if (!after) {
      listed.clear()
    }
    for (const item of page.items) {
      listed.set(item.id, item)
    }
    blocked = new Set(page.blocked)
    cursor = page.cursor
    draw()
    return true
  }

  function draw() {
    const chosen = select.value
    const offered = runnable()
    const titles = offered.map((item) => item.title)
    select.replaceChildren(
      ...offered.map(({ id, title }) =>
        element(
          'option',
          { value: id },
          titles.indexOf(title) === titles.lastIndexOf(title) ? title : `${title} · ${id}`
        )
      )
    )
    if (offered.length) {
      select.value = offered.some(({ id }) => id === chosen) ? chosen : offered[0].id
    }
    const none = listed.size
      ? t('No pipeline can run in this workspace.')
      : t('No pipelines are defined for this project.')
    picker.hidden = !offered.length
    actions.hidden = !cursor
    status.hidden = offered.length > 0
    status.textContent = none
    // a later page may still hold one that can run.
    without(listed.size && !offered.length && !cursor ? none : null)
    changed()
  }

  return {
    node,
    load(chosen) {
      workspace = chosen
      return read()
    },
    /** The exact definition the owner sees, or nothing when none can be chosen. */
    selected() {
      const item = runnable().find(({ id }) => id === select.value)
      return (
        item && {
          definition: { id: item.id, revision: item.revision, digest: item.digest },
          title: item.title
        }
      )
    }
  }
}
