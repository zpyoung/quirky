// A reviewed skill on its way from one Mercury owner to another, as `mercury-skill-v1`. Quirky
// rebuilds the payload from the fields named here, so a transcript, a credential, a grant or
// anything else attached is never passed on; checks the digest itself, so a payload changed on the
// way is refused; and refuses what the destination would refuse before it ever gets there.

import { mercuryDigest } from '../mercury/mercury-execution-policy'
import { isRecord } from '../mercury/mercury-owner-control'
import { skillFileExecutable, skillFrontmatter } from './mercury-learning-wire'

export type MercurySkillPayload = {
  format: 'mercury-skill-v1'
  name: string
  description: string
  files: Record<string, string>
  files_digest: string
  provenance: { source_revision: number }
}

const MAX_FILES = 64
const MAX_PAYLOAD_BYTES = 1024 * 1024
const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._/-]{1,256}$/
const GRANT_KEYS = ['allowed-tools', 'allowed_tools', 'tools', 'permissions']
const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{16,}/,
  /\bsk-[A-Za-z0-9-]{24,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/
]

export type MercuryPayloadRefusal =
  | 'malformed'
  | 'wrong-skill'
  | 'digest'
  | 'too-large'
  | 'unsafe-path'
  | 'executable'
  | 'grant-request'
  | 'secret'

export class MercuryPayloadError extends Error {
  constructor(readonly refusal: MercuryPayloadRefusal) {
    super(payloadRefusalText(refusal))
  }
}

/** `sha256:` over canonical `{description, files, name}`, the owner's own `files_digest`. */
export function mercurySkillFilesDigest(
  name: string,
  description: string,
  files: Record<string, string>
): string {
  return mercuryDigest({ description, files, name })
}

/** The payload exported for `name` at `revision`, rebuilt from its known fields and checked. */
export function readSkillPayload(
  value: unknown,
  expected: { name: string; revision: number }
): MercurySkillPayload {
  if (!isRecord(value) || value.format !== 'mercury-skill-v1' || !isRecord(value.files)) {
    throw new MercuryPayloadError('malformed')
  }
  const provenance = isRecord(value.provenance) ? value.provenance : {}
  if (value.name !== expected.name || provenance.source_revision !== expected.revision) {
    throw new MercuryPayloadError('wrong-skill')
  }
  if (typeof value.description !== 'string' || typeof value.files_digest !== 'string') {
    throw new MercuryPayloadError('malformed')
  }
  const files = checkedFiles(value.files)
  if (mercurySkillFilesDigest(expected.name, value.description, files) !== value.files_digest) {
    throw new MercuryPayloadError('digest')
  }
  return {
    format: 'mercury-skill-v1',
    name: expected.name,
    description: value.description,
    files,
    files_digest: value.files_digest,
    provenance: { source_revision: expected.revision }
  }
}

/** A payload Quirky builds from your edit to a pending review, digested as the owner digests. */
export function buildSkillPayload(
  name: string,
  files: Record<string, string>,
  sourceRevision: number
): MercurySkillPayload {
  const checked = checkedFiles(files)
  const description = unquote(skillFrontmatter(checked['SKILL.md'] ?? '').get('description') ?? '')
  if (!description) {
    throw new MercuryPayloadError('malformed')
  }
  return {
    format: 'mercury-skill-v1',
    name,
    description,
    files: checked,
    files_digest: mercurySkillFilesDigest(name, description, checked),
    provenance: { source_revision: sourceRevision }
  }
}

function checkedFiles(value: Record<string, unknown>): Record<string, string> {
  const entries = Object.entries(value)
  if (entries.length === 0 || !Object.hasOwn(value, 'SKILL.md')) {
    throw new MercuryPayloadError('malformed')
  }
  if (entries.length > MAX_FILES) {
    throw new MercuryPayloadError('too-large')
  }
  let bytes = 0
  const folded = new Set<string>()
  const files: Record<string, string> = {}
  for (const [path, content] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!SAFE_PATH.test(path) || folded.has(path.toLowerCase())) {
      throw new MercuryPayloadError('unsafe-path')
    }
    folded.add(path.toLowerCase())
    if (typeof content !== 'string') {
      throw new MercuryPayloadError('malformed')
    }
    bytes += Buffer.byteLength(path) + Buffer.byteLength(content)
    if (bytes > MAX_PAYLOAD_BYTES) {
      throw new MercuryPayloadError('too-large')
    }
    if (skillFileExecutable(path, content)) {
      throw new MercuryPayloadError('executable')
    }
    if (SECRET_PATTERNS.some((pattern) => pattern.test(content))) {
      throw new MercuryPayloadError('secret')
    }
    files[path] = content
  }
  const frontmatter = skillFrontmatter(files['SKILL.md'] ?? '')
  if (GRANT_KEYS.some((key) => frontmatter.has(key))) {
    throw new MercuryPayloadError('grant-request')
  }
  return files
}

function unquote(value: string): string {
  const quoted = /^(["'])(.*)\1$/.exec(value)
  return quoted?.[2] ?? value
}

export function payloadRefusalText(refusal: MercuryPayloadRefusal): string {
  switch (refusal) {
    case 'malformed':
      return "The skill isn't in a form Quirky can pass on, so nothing was shared."
    case 'wrong-skill':
      return 'Mercury exported a different skill or revision than the one you reviewed.'
    case 'digest':
      return "The skill's files don't match their digest, so nothing was shared."
    case 'too-large':
      return 'The skill is too large to share.'
    case 'unsafe-path':
      return 'The skill names a file outside itself, so nothing was shared.'
    case 'executable':
      return "The skill holds a file that isn't plain text. Executable content can't be shared."
    case 'grant-request':
      return 'SKILL.md asks for tool access, which a shared skill can’t carry.'
    case 'secret':
      return 'The skill appears to contain a credential, so nothing was shared.'
  }
}
