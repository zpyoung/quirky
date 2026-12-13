// The owner project a Mercury session belongs to, chosen by Quirky from the folder it opens the
// chat in. Project notes reach only sessions created with their project, so this binding, and
// never anything a model says, decides which project's notes a chat can recall.

import type { MercuryNativeConnection } from '../mercury/mercury-native-connection'
import { isRecord } from '../mercury/mercury-owner-control'
import { MERCURY_MEMORY_NOTES_CONTRACT } from './mercury-learning-wire'

/** The owner's project for exactly `cwd`, registered in its catalog the first time; null on an
 *  owner without project notes, whose sessions then carry no project at all. */
export async function mercuryProjectFor(
  connection: Pick<MercuryNativeConnection, 'offers' | 'request'>,
  cwd: string
): Promise<string | null> {
  const { capabilities, methods } = connection.offers
  if (!capabilities.has(MERCURY_MEMORY_NOTES_CONTRACT) || !methods.has('projects.create')) {
    return null
  }
  // idempotent per folder, so a retried create names the same project
  const created = await connection.request('projects.create', { primary_path: cwd })
  const project = created.project
  if (!isRecord(project) || typeof project.id !== 'string' || project.id.length === 0) {
    throw new Error('Mercury registered no project for this chat.')
  }
  return project.id
}
