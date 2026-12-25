import { invoke } from '@quirky/plugin-sdk/panel'
import { shortRevision } from './health-description.js'
import { button, element } from './panel-element.js'
import { refusalMessage } from './refusal-messages.js'

const CAUSES = {
  relinked: 'Pointed somewhere else',
  accepted: 'A newer version was accepted',
  followed: 'Followed when it was renamed'
}

/** What a resource pointed to before. It is only read, because none of it ever changes. */
export function createEarlierSources({ t, language, state, say, unreachable, isBusy }, render) {
  /** `{id, revision, items}`. `items` is null until it is read. */
  let open = null
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  /** Closed once it points somewhere else, because the list would miss the latest one. */
  const isOpenFor = ({ id, binding }) => open?.id === id && open.revision === binding.revision

  async function load(at) {
    const reply = await invoke('resources.bindings', { projectKey: state.key, id: at.id }).catch(
      () => null
    )
    if (open !== at) {
      return
    }
    if (reply?.ok) {
      at.items = reply.value.replaced
    } else {
      open = null
      say(reply ? refusalMessage(reply.code) : unreachable, true)
    }
    render()
  }

  function toggle(entry) {
    if (isBusy()) {
      return
    }
    open = isOpenFor(entry) ? null : { id: entry.id, revision: entry.binding.revision, items: null }
    say('')
    render()
    if (open) {
      void load(open)
    }
  }

  const sourceItem = ({ revision, source, sourceRevision, replacedAt, cause }) =>
    element(
      'li',
      { 'data-binding': String(revision) },
      element('strong', {}, source.name),
      element(
        'p',
        { class: 'meta' },
        [
          sourceRevision
            ? t('Revision {revision}', { revision: shortRevision(sourceRevision) })
            : null,
          t(CAUSES[cause]),
          date.format(replacedAt)
        ]
          .filter(Boolean)
          .join(' · ')
      )
    )

  return {
    isOpenFor,
    toggle,
    reset() {
      open = null
    },
    partFor(entry) {
      if (!open?.items || !isOpenFor(entry)) {
        return null
      }
      return element(
        'div',
        { class: 'linked', role: 'group', 'aria-label': t('Earlier sources') },
        element(
          'ul',
          { 'aria-label': t('What this pointed to before') },
          ...open.items.map(sourceItem)
        ),
        element('p', { class: 'hint' }, t('Work that used one of these still names it.')),
        button(t('Close'), 'earlier-close', () => toggle(entry), { class: 'quiet' })
      )
    }
  }
}
