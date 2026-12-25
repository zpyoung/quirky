import type { Context } from '@quirky/plugin-sdk'
import type { Actor } from './evidence-records'

/** The person at this computer, for panel commands. A tool call is an agent, so it never gets one. */
export function ownerActor({ invocation }: Pick<Context, 'invocation'>): Actor {
  if (invocation?.kind !== 'desktop' || invocation.source) {
    throw new Error('scope_denied')
  }
  return { kind: 'user', id: invocation.subject }
}
