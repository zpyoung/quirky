import { createPublicKey, type KeyObject } from 'node:crypto'

/** SPKI PEM public keys whose signatures Chat releases are trusted under; empty until provisioned. */
export const OFFICIAL_CHAT_RELEASE_PUBLIC_KEYS: readonly string[] = []

export const CHAT_RELEASE_TEST_PUBLIC_KEY_ENV = 'QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY'

function ed25519KeyFromPem(pem: string): KeyObject | null {
  try {
    const key = createPublicKey({ key: pem, format: 'pem', type: 'spki' })
    return key.asymmetricKeyType === 'ed25519' ? key : null
  } catch {
    return null
  }
}

/** The test key is honored only when unpackaged, so a shipped app can't be pointed at a different signer. */
export function chatReleaseTrustedKeys(
  env: NodeJS.ProcessEnv,
  isPackaged: boolean
): readonly KeyObject[] {
  const pems = [...OFFICIAL_CHAT_RELEASE_PUBLIC_KEYS]
  const testKey = env[CHAT_RELEASE_TEST_PUBLIC_KEY_ENV]
  if (!isPackaged && testKey) {
    pems.push(testKey)
  }
  return pems.flatMap((pem) => {
    const key = ed25519KeyFromPem(pem)
    return key ? [key] : []
  })
}
