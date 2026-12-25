import { createHash } from 'node:crypto'
import { defineDoc } from '@earendil-works/pi-durable'

/** Which text each request id was admitted with, stored in the same commit as the input. */
const InputDigests = defineDoc({
  kind: 'quirky.input-fingerprints',
  version: 1,
  scope: 'session',
  initial: () => ({ byRequest: {} }),
  checkpointWhen: () => false
})

const digest = (text) => createHash('sha256').update(text).digest('hex')

/** False, with nothing written, when `requestId` already names another text. */
export async function claimRequest(tx, requestId, text) {
  const { byRequest } = await tx.doc(InputDigests)
  const known = Object.hasOwn(byRequest, requestId) ? byRequest[requestId] : undefined
  if (known === undefined) {
    byRequest[requestId] = digest(text)
  }
  return known === undefined || known === digest(text)
}
