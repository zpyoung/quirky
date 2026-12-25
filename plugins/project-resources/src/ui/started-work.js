import { invoke } from '@quirky/plugin-sdk/panel'
import { ORIGIN_PROBLEMS } from './capture-description.js'
import { button, element } from './panel-element.js'
import { refusalMessage } from './refusal-messages.js'

const PLACES = {
  session: 'Agent in {place}',
  loop: 'Loop in {place}',
  workstream: 'Workstream in {place}'
}

/** Shows a started session or Workstream on its own page, which only the owning host can do. */
export async function openStarted({ say, unreachable }, projectKey, { kind, id }) {
  const reply = await invoke('home.open', { projectKey, item: { kind, id } }).catch(() => null)
  if (!reply?.ok) {
    say(reply ? refusalMessage(reply.code) : unreachable, true)
  } else if (reply.value.opened) {
    say('')
  } else {
    say(ORIGIN_PROBLEMS[reply.value.state], true)
  }
}

/** Names one start among the places that use a resource. A loop has no page of its own to open. */
export function startedUse({ kind, id, name }, { t, canEdit, openStart }) {
  const text = t(PLACES[kind], { place: name })
  return canEdit && kind !== 'loop'
    ? button(text, `used-${id}`, () => openStart({ kind, id }), { class: 'quiet' })
    : element('span', {}, text)
}
