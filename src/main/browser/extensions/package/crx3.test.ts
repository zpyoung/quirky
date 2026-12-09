import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { verifyCrx3 } from './crx3'

type TestKey = { privateKey: KeyObject; der: Buffer; tag: number }

const archive = Buffer.from('archive bytes covered by the signature')
let rsa: TestKey
let ec: TestKey

beforeAll(() => {
  const rsaPair = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const ecPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  rsa = {
    privateKey: rsaPair.privateKey,
    der: rsaPair.publicKey.export({ type: 'spki', format: 'der' }),
    tag: 2
  }
  ec = {
    privateKey: ecPair.privateKey,
    der: ecPair.publicKey.export({ type: 'spki', format: 'der' }),
    tag: 3
  }
})

function varint(value: number): Buffer {
  const bytes: number[] = []
  while (value >= 128) {
    bytes.push((value % 128) | 128)
    value = Math.floor(value / 128)
  }
  return Buffer.from([...bytes, value])
}

function field(tag: number, bytes: Buffer): Buffer {
  return Buffer.concat([varint((tag << 3) | 2), varint(bytes.length), bytes])
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(value)
  return bytes
}

function signedPackage(developer: TestKey, signers: TestKey[], duplicateHeader = false) {
  const crxId = createHash('sha256').update(developer.der).digest().subarray(0, 16)
  const id = crxId
    .toString('hex')
    .replace(/./g, (digit) => 'abcdefghijklmnop'[Number.parseInt(digit, 16)])
  const headerData = field(1, crxId)
  const data = Buffer.concat([
    Buffer.from('CRX3 SignedData\0'),
    uint32(headerData.length),
    headerData,
    archive
  ])
  const proofs = signers.map(({ tag, der, privateKey }) =>
    field(tag, Buffer.concat([field(1, der), field(2, sign('sha256', data, privateKey))]))
  )
  const signed = field(10000, headerData)
  const header = Buffer.concat(duplicateHeader ? [...proofs, signed, signed] : [...proofs, signed])
  return {
    id,
    bytes: Buffer.concat([Buffer.from('Cr24'), uint32(3), uint32(header.length), header, archive])
  }
}

const developerOnly = { requirePublisherProof: false }

describe('CRX3 proofs', () => {
  it.each(['RSA', 'ECDSA'])('returns the verified %s developer key and archive', (algorithm) => {
    const key = algorithm === 'RSA' ? rsa : ec
    const { id, bytes } = signedPackage(key, [ec, rsa])
    expect(verifyCrx3(bytes, id, developerOnly)).toEqual({ publicKey: key.der, archive })
  })

  it('does not accept another valid signer in place of the pinned publisher', () => {
    const { id, bytes } = signedPackage(rsa, [rsa, ec])
    expect(() => verifyCrx3(bytes, id)).toThrow('not signed by the Chrome Web Store')
  })

  it('rejects a package for a different ID even if all its proofs are valid', () => {
    const { id: wrong } = signedPackage(ec, [ec])
    const { bytes } = signedPackage(rsa, [rsa])
    expect(() => verifyCrx3(bytes, wrong, developerOnly)).toThrow('different extension')
  })

  it('rejects a signed ID without a proof from its developer key', () => {
    const { id, bytes } = signedPackage(rsa, [ec])
    expect(() => verifyCrx3(bytes, id, developerOnly)).toThrow('not signed by its own key')
  })

  it('rejects tampering with the archive after signing', () => {
    const { id, bytes } = signedPackage(rsa, [rsa])
    bytes[bytes.length - 1] ^= 0xff
    expect(() => verifyCrx3(bytes, id, developerOnly)).toThrow('signature does not verify')
  })

  it('rejects an extra proof with a key of the wrong algorithm', () => {
    const { id, bytes } = signedPackage(rsa, [rsa, { ...ec, tag: 2 }])
    expect(() => verifyCrx3(bytes, id, developerOnly)).toThrow('key does not match its algorithm')
  })

  it('rejects ambiguous copies of the signed header', () => {
    const { id, bytes } = signedPackage(rsa, [rsa], true)
    expect(() => verifyCrx3(bytes, id, developerOnly)).toThrow('duplicate signature fields')
  })

  it('rejects CRX2 and truncated CRX3 headers', () => {
    const { id, bytes } = signedPackage(rsa, [rsa])
    expect(() => verifyCrx3(bytes.subarray(0, 50), id, developerOnly)).toThrow(
      'Malformed CRX header'
    )
    bytes.writeUInt32LE(2, 4)
    expect(() => verifyCrx3(bytes, id, developerOnly)).toThrow('Only CRX3')
  })
})
