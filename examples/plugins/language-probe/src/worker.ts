import { definePlugin, type Context } from '@quirky/plugin-sdk'

const LANGUAGES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript'
}

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new Error('invalid_input')
  }
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('invalid_input')
  }
  return value
}

function ordinal(value: unknown): number {
  if (typeof value !== 'number') {
    throw new Error('invalid_input')
  }
  return value
}

function kindFrom(value: unknown): 'definition' | 'references' | 'implementations' {
  if (value === 'definition' || value === 'references' || value === 'implementations') {
    return value
  }
  throw new Error('invalid_input')
}

/** Answers from a language server, or says to search the text instead and why. */
async function locate(ctx: Context, raw: unknown) {
  const input = fields(raw)
  const operationId = text(input.operationId)
  const projectKey = text(input.projectKey)
  const relativePath = text(input.relativePath)
  const document = { relativePath, contentDigest: text(input.contentDigest) }
  const kind = kindFrom(input.kind)
  const position = { line: ordinal(input.line), column: ordinal(input.column) }
  try {
    const extension = relativePath.slice(relativePath.lastIndexOf('.') + 1)
    const opened = await ctx.languageNavigation.open({
      operationId,
      projectKey,
      workspaceId: text(input.workspaceId),
      language: LANGUAGES[extension] ?? extension.toLowerCase()
    })
    if (opened.status !== 'open') {
      return opened.status === 'unavailable'
        ? { status: 'search_text', reason: opened.reason }
        : opened
    }
    const answer = await ctx.languageNavigation.query({
      operationId,
      projectKey,
      document,
      lease: opened.lease,
      kind,
      position
    })
    if (answer.status === 'unavailable') {
      return { status: 'search_text', reason: answer.reason }
    }
    if (answer.status !== 'ok') {
      return answer
    }
    // An empty list proves nothing while part of the program is missing.
    return answer.locations.length === 0 && answer.partial.length > 0
      ? { status: 'search_text', reason: answer.partial[0] }
      : { status: 'located', locations: answer.locations, partial: answer.partial }
  } finally {
    // By operation ID, which also covers an open whose answer never arrived.
    await ctx.languageNavigation.close({ projectKey, operationId })
  }
}

export default definePlugin({
  prepare(registry) {
    registry.command('language.locate', locate)
  }
})
