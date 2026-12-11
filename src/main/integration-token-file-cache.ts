import { readFileSync } from 'node:fs'
import type { IntegrationCredentialService } from '../shared/integration-credential-errors'
import {
  completeSecretOperations,
  waitForSecret,
  type SecretOperation
} from '../shared/secret-store'
import { runCredentialFileOperation } from './credentials/credential-file-operations'
import {
  CredentialDecryptionError,
  credentialFileHasContent,
  readStoredCredentialToken
} from './integration-credential-file'
import {
  createIntegrationStateFileCache,
  type IntegrationStateFileCache
} from './integration-state-file-cache'

type TokenFileState = { present: boolean; token?: string; error?: string }
const MAX_CREDENTIAL_ENTRIES = 128

export function createIntegrationTokenFileCache(args: {
  service: IntegrationCredentialService
  filePath: (id: string) => string
}) {
  const entries = new Map<string, IntegrationStateFileCache<TokenFileState>>()
  const stateFor = (id: string): TokenFileState => {
    let entry = entries.get(id)
    if (!entry) {
      entry = createIntegrationStateFileCache<TokenFileState>({
        filePath: () => args.filePath(id),
        readFromDisk: () => ({ present: credentialFileHasContent(args.filePath(id)) })
      })
    }
    entries.delete(id)
    entries.set(id, entry)
    while (entries.size > MAX_CREDENTIAL_ENTRIES) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) {
        break
      }
      entries.delete(oldest)
    }
    return entry.get()
  }
  function* readToken(id: string, force: boolean): Generator<Promise<void>, string | null> {
    const state = stateFor(id)
    if (state.token !== undefined) {
      return state.token
    }
    if (!force || !state.present) {
      return null
    }
    try {
      const token = yield* waitForSecret(
        readStoredCredentialToken(args.service, readFileSync(args.filePath(id)))
      )
      if (stateFor(id) !== state) {
        return null
      }
      state.token = token ?? undefined
      state.error = undefined
      return token
    } catch (error) {
      if (error instanceof CredentialDecryptionError && stateFor(id) === state) {
        state.error = error.message
        throw error
      }
      return null
    }
  }
  return {
    has(id: string): boolean {
      return stateFor(id).present
    },
    read(id: string, force = true): SecretOperation<string | null> {
      return runCredentialFileOperation(args.filePath(id), () =>
        completeSecretOperations(readToken(id, force))
      )
    },
    error(id: string): string | undefined {
      return stateFor(id).error
    },
    forget(id: string): void {
      entries.delete(id)
    },
    clear(): void {
      entries.clear()
    }
  }
}
