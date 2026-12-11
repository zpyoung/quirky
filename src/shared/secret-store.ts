/**
 * SecretStore abstracts at-rest secret encryption that the desktop gets from
 * Electron's `safeStorage` (OS keychain). A plain-Node host installs its own
 * implementation so core modules never import `electron`.
 *
 * The contract mirrors safeStorage exactly, including the part that matters most:
 * `isEncryptionAvailable()` may return false. A store that cannot seal must say so
 * rather than throw; how a caller degrades is its own decision (persistence retains
 * the prior sealed blob rather than writing plaintext). See `describeProtectionGap()`,
 * which exists so the reason reaches the user, not a console warning nobody reads.
 */

export type SecretStore = {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(cipher: Buffer): string
  /**
   * Why separate from `isEncryptionAvailable()`: that answers "can this host seal and
   * unseal at all", which must stay true for a backend that seals weakly — flipping it
   * would stop `decryptWithStatus()` even attempting, and every already-stored
   * credential would read back empty. This answers the different question a user cares
   * about: "is my data actually protected at rest?"
   *
   * Non-null means the protection is not what a user would assume — either no sealing,
   * or sealing with a backend that does not meaningfully protect. Null means sealed.
   */
  describeProtectionGap(): string | null
}

export type AwaitableSecretStore = {
  [Method in keyof SecretStore]: (
    ...args: Parameters<SecretStore[Method]>
  ) => ReturnType<SecretStore[Method]> | Promise<ReturnType<SecretStore[Method]>>
}

export type SecretOperation<T> = T | Promise<T>

export function mapSecretOperation<T, R>(
  operation: SecretOperation<T>,
  ready: (value: T) => SecretOperation<R>
): SecretOperation<R> {
  return operation instanceof Promise ? operation.then(ready) : ready(operation)
}

export function recoverSecretOperation<T, R>(
  operation: () => SecretOperation<T>,
  ready: (value: T) => SecretOperation<R>,
  unavailable: () => R
): SecretOperation<R> {
  let result: SecretOperation<T>
  try {
    result = operation()
  } catch {
    return unavailable()
  }
  return result instanceof Promise ? result.then(ready, unavailable) : ready(result)
}

export function completeSecretOperations<T>(
  sequence: Generator<SecretOperation<void>, T>
): SecretOperation<T> {
  function advance(step: IteratorResult<SecretOperation<void>, T>): SecretOperation<T> {
    while (!step.done) {
      if (step.value instanceof Promise) {
        return step.value.then(
          () => advance(sequence.next()),
          (error: unknown) => advance(sequence.throw(error))
        )
      }
      step = sequence.next()
    }
    return step.value
  }
  return advance(sequence.next())
}

export function* waitForSecret<T>(operation: SecretOperation<T>): Generator<Promise<void>, T> {
  if (!(operation instanceof Promise)) {
    return operation
  }
  let resolved!: T
  yield operation.then((value) => {
    resolved = value
  })
  return resolved
}

export function requireSynchronousSecretOperation<T>(operation: SecretOperation<T>): T {
  if (operation instanceof Promise) {
    throw new Error('The desktop Keychain requires an awaited secret operation')
  }
  return operation
}

/**
 * Why a global symbol and not a module-level `let`: `vi.resetModules()` gives the
 * re-imported graph a fresh copy of this module, so a store installed before the reset
 * would silently read back as uninstalled — and `getSecretStore()` throws on that.
 * Anchoring to the realm keeps one instance per process however often the module
 * registry is rebuilt.
 */
const SLOT = Symbol.for('quirky.host.secretStore')

type Slot = { [SLOT]?: AwaitableSecretStore | null }

function slot(): Slot {
  return globalThis as unknown as Slot
}

function read(): AwaitableSecretStore | null {
  return slot()[SLOT] ?? null
}

export function setSecretStore(store: AwaitableSecretStore): void {
  slot()[SLOT] = store
}

export function getSecretStore(): AwaitableSecretStore {
  const current = read()
  if (!current) {
    throw new Error(
      'SecretStore not initialized — call setSecretStore() during startup before reading or writing secrets'
    )
  }
  return current
}

export function hasSecretStore(): boolean {
  return read() !== null
}

/** Test-only: drop the installed store so suites do not leak one across files. */
export function _resetSecretStoreForTests(): void {
  slot()[SLOT] = null
}
