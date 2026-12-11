import type { SecretOperation } from '../../shared/secret-store'
import { runKeyedSerializedOperation } from '../cli/keyed-promise-queue'

const pendingOperations = new Map<string, Promise<void>>()

/** Keep reads, writes and clears ordered across Keychain waits, including concurrent callers. */
export function runCredentialFileOperation<T>(
  path: string,
  operation: () => SecretOperation<T>
): SecretOperation<T> {
  if (pendingOperations.has(path)) {
    return runKeyedSerializedOperation(pendingOperations, path, async () => operation())
  }
  const result = operation()
  return result instanceof Promise
    ? runKeyedSerializedOperation(pendingOperations, path, () => result)
    : result
}
