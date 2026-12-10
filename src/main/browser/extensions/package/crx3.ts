import { createHash, createPublicKey, createVerify } from 'node:crypto'

const SIGNED_DATA_PREFIX = Buffer.from('CRX3 SignedData\0')
const MAX_HEADER_BYTES = 256 * 1024
const MAX_PROOFS = 16
const MAX_PROOF_BYTES = 16 * 1024
// SHA-256 of the production publisher SPKI, from Chromium's crx_verifier.cc.
const WEB_STORE_PUBLISHER_KEY_HASH =
  '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf'

export type VerifiedCrx = { publicKey: Buffer; archive: Buffer }

type BytesField = { number: number; data: Buffer }
type Proof = { algorithm: 'rsa' | 'ec'; publicKey: Buffer; signature: Buffer }

function readUint32Varint(buffer: Buffer, start: number): { value: number; end: number } {
  let value = 0
  for (let index = 0; index < 5 && start + index < buffer.length; index++) {
    const byte = buffer[start + index]
    if (index === 4 && byte > 15) {
      break
    }
    value += (byte & 0x7f) * 2 ** (index * 7)
    if (byte < 128) {
      return { value, end: start + index + 1 }
    }
  }
  throw new Error('Malformed CRX header')
}

function skipUint64Varint(buffer: Buffer, start: number): number {
  for (let index = 0; index < 10 && start + index < buffer.length; index++) {
    const byte = buffer[start + index]
    if (index === 9 && byte > 1) {
      break
    }
    if (byte < 128) {
      return start + index + 1
    }
  }
  throw new Error('Malformed CRX header')
}

function* readBytesFields(buffer: Buffer): Generator<BytesField> {
  let offset = 0
  while (offset < buffer.length) {
    const tag = readUint32Varint(buffer, offset)
    const number = Math.floor(tag.value / 8)
    const wire = tag.value % 8
    offset = tag.end
    if (number === 0) {
      throw new Error('Malformed CRX header')
    }
    if (wire === 0) {
      offset = skipUint64Varint(buffer, offset)
    } else if (wire === 1 || wire === 5) {
      offset += wire === 1 ? 8 : 4
    } else if (wire === 2) {
      const length = readUint32Varint(buffer, offset)
      offset = length.end + length.value
      if (offset > buffer.length) {
        throw new Error('Malformed CRX header')
      }
      yield { number, data: buffer.subarray(length.end, offset) }
    } else {
      throw new Error('Malformed CRX header')
    }
    if (offset > buffer.length) {
      throw new Error('Malformed CRX header')
    }
  }
}

function uniqueField(previous: Buffer | undefined, value: Buffer): Buffer {
  if (previous !== undefined) {
    throw new Error('CRX has duplicate signature fields')
  }
  return value
}

function readProof(algorithm: Proof['algorithm'], data: Buffer): Proof {
  let publicKey: Buffer | undefined
  let signature: Buffer | undefined
  for (const field of readBytesFields(data)) {
    if (field.number === 1) {
      publicKey = uniqueField(publicKey, field.data)
    } else if (field.number === 2) {
      signature = uniqueField(signature, field.data)
    }
  }
  if (!publicKey?.length || !signature?.length) {
    throw new Error('CRX signature is incomplete')
  }
  return { algorithm, publicKey, signature }
}

function extensionId(hash: Buffer): string {
  let id = ''
  for (const byte of hash.subarray(0, 16)) {
    id += String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))
  }
  return id
}

/** Checks the signed id, all RSA/ECDSA proofs, and by default the production publisher pin. */
export function verifyCrx3(
  file: Buffer,
  expectedId: string,
  { requirePublisherProof = true } = {}
): VerifiedCrx {
  if (file.length < 12 || file.toString('latin1', 0, 4) !== 'Cr24') {
    throw new Error('Not a CRX file')
  }
  if (file.readUInt32LE(4) !== 3) {
    throw new Error('Only CRX3 packages are supported')
  }
  const headerSize = file.readUInt32LE(8)
  if (headerSize > MAX_HEADER_BYTES || 12 + headerSize >= file.length) {
    throw new Error('Malformed CRX header')
  }

  const proofs: Proof[] = []
  let signedHeader: Buffer | undefined
  for (const { number, data } of readBytesFields(file.subarray(12, 12 + headerSize))) {
    if (number === 2 || number === 3) {
      if (proofs.length >= MAX_PROOFS || data.length > MAX_PROOF_BYTES) {
        throw new Error('CRX has too much signature data')
      }
      proofs.push(readProof(number === 2 ? 'rsa' : 'ec', data))
    } else if (number === 10000) {
      signedHeader = uniqueField(signedHeader, data)
    }
  }
  let signedId: Buffer | undefined
  if (signedHeader) {
    for (const { number, data } of readBytesFields(signedHeader)) {
      if (number === 1) {
        signedId = uniqueField(signedId, data)
      }
    }
  }
  if (!signedHeader || signedId?.length !== 16) {
    throw new Error('CRX has no signed id')
  }
  if (extensionId(signedId) !== expectedId) {
    throw new Error('CRX belongs to a different extension')
  }

  let developerKey: Buffer | undefined
  let hasPublisher = false
  for (const { publicKey } of proofs) {
    const hash = createHash('sha256').update(publicKey).digest()
    if (hash.subarray(0, 16).equals(signedId)) {
      if (developerKey && !developerKey.equals(publicKey)) {
        throw new Error('CRX has ambiguous developer keys')
      }
      developerKey = publicKey
    }
    hasPublisher ||= hash.toString('hex') === WEB_STORE_PUBLISHER_KEY_HASH
  }
  if (!developerKey) {
    throw new Error('CRX is not signed by its own key')
  }
  if (requirePublisherProof && !hasPublisher) {
    throw new Error('CRX is not signed by the Chrome Web Store')
  }

  const archive = file.subarray(12 + headerSize)
  const signedHeaderLength = Buffer.alloc(4)
  signedHeaderLength.writeUInt32LE(signedHeader.length)
  for (const { algorithm, publicKey, signature } of proofs) {
    const key = createPublicKey({ key: publicKey, format: 'der', type: 'spki' })
    if (key.asymmetricKeyType !== algorithm) {
      throw new Error('CRX signature key does not match its algorithm')
    }
    if (
      !createVerify('sha256')
        .update(SIGNED_DATA_PREFIX)
        .update(signedHeaderLength)
        .update(signedHeader)
        .update(archive)
        .verify(key, signature)
    ) {
      throw new Error('CRX signature does not verify')
    }
  }
  return { publicKey: developerKey, archive }
}
