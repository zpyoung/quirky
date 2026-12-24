import {
  definePlugin,
  type Context,
  type SourceSnapshotOpenRequest,
  type SourceSnapshotReadResult
} from '@quirky/plugin-sdk'

type Workspace = { operationId: string; projectKey: string; workspaceId: string }
type Passage = { relativePath: string; startLine: number; endLine: number }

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

function workspaceFrom(value: Record<string, unknown>): Workspace {
  return {
    operationId: text(value.operationId),
    projectKey: text(value.projectKey),
    workspaceId: text(value.workspaceId)
  }
}

function passageFrom(value: Record<string, unknown>): Passage {
  const { startLine, endLine } = value
  if (typeof startLine !== 'number' || typeof endLine !== 'number') {
    throw new Error('invalid_input')
  }
  return { relativePath: text(value.relativePath), startLine, endLine }
}

/** Closes by operation ID, which also covers an open whose answer never arrived. */
async function withSnapshot<T>(
  ctx: Context,
  request: SourceSnapshotOpenRequest,
  work: (handle: string) => Promise<T>
) {
  const { operationId, projectKey } = request
  try {
    const opened = await ctx.sourceSnapshots.open(request)
    return opened.status === 'open' ? await work(opened.handle) : opened
  } finally {
    await ctx.sourceSnapshots.close({ projectKey, operationId })
  }
}

/** Reads every page of one passage. The citation covers the pages read, not only the last one. */
async function readPassage(
  ctx: Context,
  projectKey: string,
  handle: string,
  { relativePath, startLine, endLine }: Passage
): Promise<SourceSnapshotReadResult> {
  const target = { projectKey, handle, relativePath }
  const first = await ctx.sourceSnapshots.read({ ...target, startLine, endLine })
  if (first.status !== 'ok') {
    return first
  }
  let { text: passage, cursor, citation } = first
  while (cursor) {
    const page = await ctx.sourceSnapshots.read({ ...target, cursor })
    if (page.status !== 'ok') {
      return page
    }
    passage += page.text
    cursor = page.cursor
    citation = {
      ...citation,
      anchor: { ...citation.anchor, endLine: page.citation.anchor.endLine }
    }
  }
  return { ...first, text: passage, cursor, citation }
}

async function survey(ctx: Context, raw: unknown) {
  const input = workspaceFrom(fields(raw))
  return withSnapshot(ctx, input, async (handle) => {
    let lines = 0
    let cursor: string | undefined
    while (true) {
      const page = await ctx.sourceSnapshots.list({
        projectKey: input.projectKey,
        handle,
        ...(cursor ? { cursor } : {})
      })
      if (page.status !== 'ok') {
        return page
      }
      lines = page.items.reduce((total, item) => total + item.lines, lines)
      if (!page.cursor) {
        return { status: 'surveyed', lines, source: page.source, coverage: page.coverage }
      }
      cursor = page.cursor
    }
  })
}

/** Returns the locator to save. The handle and the text stay out of it. */
async function cite(ctx: Context, raw: unknown) {
  const workspace = workspaceFrom(fields(raw))
  const passage = passageFrom(fields(raw))
  const select = { kind: 'files' as const, files: [{ relativePath: passage.relativePath }] }
  return withSnapshot(ctx, { ...workspace, select }, async (handle) => {
    const read = await readPassage(ctx, workspace.projectKey, handle, passage)
    return read.status === 'ok' ? { status: 'cited', citation: read.citation } : read
  })
}

/** Opens new access under today's grants. A file that changed since comes back as stale. */
async function resolve(ctx: Context, raw: unknown) {
  const input = fields(raw)
  const citation = fields(input.citation)
  const source = fields(citation.source)
  const anchor = fields(citation.anchor)
  const workspace = workspaceFrom({ ...source, operationId: input.operationId })
  const passage = passageFrom(anchor)
  const file = { relativePath: passage.relativePath, contentDigest: text(anchor.contentDigest) }
  const request = {
    ...workspace,
    hostId: text(source.hostId),
    select: { kind: 'files' as const, files: [file] }
  }
  return withSnapshot(ctx, request, async (handle) => {
    const read = await readPassage(ctx, workspace.projectKey, handle, passage)
    return read.status === 'ok' ? { status: 'resolved', text: read.text } : read
  })
}

export default definePlugin({
  prepare(registry) {
    registry.command('source.survey', survey)
    registry.command('source.cite', cite)
    registry.command('source.resolve', resolve)
  }
})
