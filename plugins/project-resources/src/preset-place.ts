import type { Invocation, ProjectCatalog } from '@quirky/plugin-sdk'
import { createHmac, randomBytes } from 'node:crypto'
import { ReferenceRefusal } from './reference-refusal'
import { placesToStart } from './start-checks'

/** A new worker makes a new one, and then a paired device reads the list again. */
const HANDLE_KEY = randomBytes(32)

/** A worktree key holds its absolute path, so a paired device gets a name that says nothing. */
const handleFor = (
  { kind, subject }: Pick<Invocation, 'kind' | 'subject'>,
  projectKey: string,
  workspaceKey: string
): string =>
  kind === 'desktop'
    ? workspaceKey
    : `place_${createHmac('sha256', HANDLE_KEY)
        .update(JSON.stringify([subject, projectKey, workspaceKey]))
        .digest('hex')}`

type Asked = { caller: Invocation; catalog: ProjectCatalog; projectKey: string }

/** Where a preset of this project can be opened. */
export const placesFor = ({ caller, catalog, projectKey }: Asked) =>
  placesToStart(catalog, projectKey).map(({ id, kind, name }) => ({
    place: handleFor(caller, projectKey, id),
    kind,
    name
  }))

/** The workspace that this caller was shown under `place`. */
export function requirePlace(
  { caller, catalog, projectKey }: Asked,
  place: string
): { id: string; name: string } {
  const found = placesToStart(catalog, projectKey).find(
    ({ id }) => handleFor(caller, projectKey, id) === place
  )
  if (!found) {
    throw new ReferenceRefusal('unknown_workspace')
  }
  return found
}
