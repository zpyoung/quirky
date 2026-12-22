// Stands in for './e2ee': sealing is a visible prefix, so suites can read and forge frames.
export const generateKeyPair = () => ({
  publicKey: new Uint8Array(32),
  secretKey: new Uint8Array(32)
})
export const deriveSharedKey = () => new Uint8Array(32)
export const publicKeyFromBase64 = () => new Uint8Array(32)
export const publicKeyToBase64 = () => 'client-public-key'
export const encrypt = (plaintext: string) => `encrypted:${plaintext}`
export const decrypt = (raw: string) =>
  raw === 'undecryptable' ? null : raw.replace(/^encrypted:/, '')
export const decryptBytes = (bytes: Uint8Array) => bytes
