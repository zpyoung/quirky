import { execFile } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

const BUILD_SCRIPT = path.join('config', 'scripts', 'build-chat-release.mjs')
const BUILD_TIMEOUT_MS = 240_000

export type ChatReleaseSigner = {
  /** SPKI PEM, for `QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY`. */
  publicKeyPem: string
  /** PKCS8 PEM file, for the build script's `--signing-key`. */
  privateKeyPath: string
}

export type BuiltChatRelease = {
  releaseId: string
  version: string
  /** The signed `.qcr` envelope, ready for `chatRelease.installFromFile`. */
  envelopePath: string
}

/** An ephemeral Ed25519 key pair whose private half is written under `dir`. */
export function createChatReleaseSigner(dir: string): ChatReleaseSigner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  mkdirSync(dir, { recursive: true })
  const privateKeyPath = path.join(dir, 'signing-key.pem')
  writeFileSync(privateKeyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600
  })
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPath
  }
}

/**
 * Builds and signs one release with the repo's own build script, run from the repo root. `entry`
 * is a repo-relative path to a fixture view; leave it out to build the bundled chat.
 */
export async function buildChatRelease(options: {
  signer: ChatReleaseSigner
  outDir: string
  version: string
  entry?: string
}): Promise<BuiltChatRelease> {
  const { signer, outDir, version, entry } = options
  const args = [
    BUILD_SCRIPT,
    '--out',
    outDir,
    '--version',
    version,
    '--signing-key',
    signer.privateKeyPath,
    ...(entry ? ['--entry', path.resolve(process.cwd(), entry)] : [])
  ]
  const { stdout } = await run(process.execPath, args, {
    cwd: process.cwd(),
    timeout: BUILD_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024
  })
  const releaseId = stdout.trim().split('\n').at(-1)?.trim()
  if (!releaseId) {
    throw new Error(`The release build for ${version} printed no release id`)
  }
  return { releaseId, version, envelopePath: path.join(outDir, `quirky-chat-${version}.qcr`) }
}
