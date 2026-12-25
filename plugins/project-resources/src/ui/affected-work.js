import { button, element } from './panel-element.js'
import { startedUse } from './started-work.js'

/**
 * Everything that uses a resource, so someone can go and decide what a change means there. The
 * worker only names what this caller can see, and each owner checks access again when it is opened.
 */
export function affectedWork({ placements, associations, inherited, starts }, actions) {
  const { t, canEdit, showCollection, showWork } = actions
  if (placements.length + associations.length + starts.length === 0) {
    return null
  }
  const quiet = { class: 'quiet' }
  return element(
    'p',
    { class: 'meta', 'data-affected': '' },
    element('span', {}, t('Used in')),
    ...placements.flatMap(({ collectionId, collectionName }) => [
      ' ',
      button(collectionName, `used-${collectionId}`, () => showCollection(collectionId), quiet)
    ]),
    ...[...associations, ...inherited].flatMap(({ id, kind, name }) => [
      ' ',
      canEdit && kind === 'workstream'
        ? button(name, `used-${id}`, () => showWork(id), quiet)
        : element('span', {}, name)
    ]),
    ...starts.flatMap((start) => [' ', startedUse(start, actions)])
  )
}

/** The newest work that was started from a resource, or null when there is none. */
export const startedFrom = ({ starts }, actions) =>
  starts.length > 0
    ? element(
        'p',
        { class: 'meta', 'data-started': '' },
        element('span', {}, actions.t('Used in')),
        ...starts.flatMap((start) => [' ', startedUse(start, actions)])
      )
    : null
