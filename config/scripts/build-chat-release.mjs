import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { build } from 'vite'
import {
  CHAT_RELEASE_ENVELOPE_FORMAT,
  canonicalChatReleaseManifestBytes,
  chatReleaseIdFor,
  parseChatReleaseEnvelope,
  parseChatReleaseManifest
} from '../../src/shared/chat-plugin/chat-release-manifest.ts'
import { resolveBuildSourceCommit } from './build-source-commit.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../..')
const BUILD_CONFIG = join(REPO_ROOT, 'config/chat-release/vite.chat-release.config.ts')
const DEFAULT_ENTRY = 'src/renderer/src/components/chat/chat-view-entry.tsx'
const VERSION_MODULE = '../../src/renderer/src/components/chat/chat-release-version.ts'
const BUILD_INFO_FILE = 'chat-release-build.json'
const ENTRY_FILE = 'chat.mjs'
const STYLE_FILE = 'chat.css'

const USAGE =
  'Usage: node config/scripts/build-chat-release.mjs --out <dir> --signing-key <pkcs8-pem-path> [--version <semver>] [--entry <path>]'

function fail(message) {
  console.error(message)
  process.exit(1)
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function readOptions() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      version: { type: 'string' },
      entry: { type: 'string' },
      'signing-key': { type: 'string' }
    },
    strict: true
  })
  if (!values.out || !values['signing-key']) {
    fail(USAGE)
  }
  return {
    out: resolve(values.out),
    version: values.version,
    entry: resolve(values.entry ?? join(REPO_ROOT, DEFAULT_ENTRY)),
    signingKey: resolve(values['signing-key'])
  }
}

async function bundledVersion() {
  const { CHAT_BUNDLED_RELEASE_VERSION } = await import(VERSION_MODULE)
  return CHAT_BUNDLED_RELEASE_VERSION
}

async function loadSigningKey(path) {
  const key = createPrivateKey(await readFile(path))
  if (key.asymmetricKeyType !== 'ed25519') {
    fail(`${path} is a ${key.asymmetricKeyType} key; Chat releases are signed with Ed25519`)
  }
  return key
}

function assetBytes(output) {
  if (output.type === 'chunk') {
    return Buffer.from(output.code)
  }
  return Buffer.from(output.source)
}

async function buildChatFiles(entry) {
  // the renderer config resolves its paths from the working directory; inline config arrays
  // are appended to the file's, so only the entry is overridden here
  process.chdir(REPO_ROOT)
  const result = await build({
    root: REPO_ROOT,
    configFile: BUILD_CONFIG,
    logLevel: 'warn',
    build: { write: false, lib: { entry } }
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((one) => one.output ?? [])
  const info = outputs.find((output) => output.fileName === BUILD_INFO_FILE)
  if (!info) {
    fail(`The build did not emit ${BUILD_INFO_FILE}`)
  }
  const files = outputs.filter((output) => output.fileName !== BUILD_INFO_FILE)
  const names = files.map((file) => file.fileName).sort()
  if (names.join() !== [STYLE_FILE, ENTRY_FILE].join()) {
    fail(
      `Expected the build to output exactly ${ENTRY_FILE} and ${STYLE_FILE}, got: ${names.join(', ')}`
    )
  }
  return {
    buildInfo: JSON.parse(assetBytes(info).toString('utf8')),
    files: Object.fromEntries(files.map((file) => [file.fileName, assetBytes(file)]))
  }
}

function assembleManifest({ version, buildInfo, files }) {
  const manifest = {
    schema: 1,
    id: 'quirky.chat',
    version,
    contract: buildInfo.contract,
    entry: ENTRY_FILE,
    styles: [STYLE_FILE],
    files: Object.fromEntries(
      Object.entries(files).map(([name, bytes]) => [
        name,
        { sha256: sha256Hex(bytes), bytes: bytes.length }
      ])
    ),
    requires: buildInfo.requires,
    builtAt: new Date().toISOString(),
    sourceCommit: resolveBuildSourceCommit()
  }
  return parseChatReleaseManifest(manifest)
}

function signEnvelope(manifest, files, key) {
  const canonical = canonicalChatReleaseManifestBytes(manifest)
  const signature = sign(null, canonical, key)
  if (!verify(null, canonical, createPublicKey(key), signature)) {
    fail('The release signature does not verify against the signing key')
  }
  const envelope = {
    format: CHAT_RELEASE_ENVELOPE_FORMAT,
    manifest,
    signature: signature.toString('base64'),
    files: Object.fromEntries(
      Object.entries(files).map(([name, bytes]) => [name, bytes.toString('base64')])
    )
  }
  return parseChatReleaseEnvelope(envelope)
}

async function main() {
  const options = readOptions()
  const key = await loadSigningKey(options.signingKey)
  const version = options.version ?? (await bundledVersion())
  const { buildInfo, files } = await buildChatFiles(options.entry)
  const manifest = assembleManifest({ version, buildInfo, files })
  const envelope = signEnvelope(manifest, files, key)
  await mkdir(options.out, { recursive: true })
  await writeFile(join(options.out, `quirky-chat-${version}.qcr`), JSON.stringify(envelope))
  console.log(chatReleaseIdFor(manifest, sha256Hex))
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)))
