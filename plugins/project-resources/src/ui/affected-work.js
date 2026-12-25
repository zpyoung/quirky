import { button, element } from './panel-element.js'

/**
 * Everything that uses a resource, so someone can go and decide what a change means there. The
 * worker only names what this caller can see, and each owner checks access again when it is opened.
 */
export function affectedWork(
  { placements, associations, inherited },
  { t, canEdit, showCollection, showWork }
) {
  if (placements.length + associations.length === 0) {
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
    ])
  )
}
