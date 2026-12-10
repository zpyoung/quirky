import { getRequiredStringFlag, getRequiredStringFlagAllowingEmpty } from './flags'
import { RuntimeClientError } from './runtime-client'

export async function readStdinBytes(label: string): Promise<Buffer> {
  if (process.stdin.isTTY) {
    throw new RuntimeClientError('invalid_argument', `stdin ${label} requested but stdin is a TTY`)
  }
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  }
  return Buffer.concat(chunks)
}

export async function getFlagOrStdinPayload(
  flags: Map<string, string | boolean>,
  name: 'text' | 'value',
  { allowEmptyStdin = false, trimTrailingNewline = false } = {}
): Promise<string> {
  const stdinFlag = `${name}-stdin`
  if (!flags.has(stdinFlag)) {
    return name === 'value'
      ? getRequiredStringFlagAllowingEmpty(flags, name)
      : getRequiredStringFlag(flags, name)
  }
  if (flags.has(name)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Use either --${name} or --${stdinFlag}, not both`
    )
  }
  const raw = (await readStdinBytes('payload')).toString('utf8')
  const payload = trimTrailingNewline ? raw.replace(/\r?\n$/, '') : raw
  if (!payload && !allowEmptyStdin) {
    throw new RuntimeClientError('invalid_argument', `Missing ${name} from stdin`)
  }
  return payload
}
