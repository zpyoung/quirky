import { definePlugin, type Context } from '@quirky/plugin-sdk'

type InspectInput = { projectKey: string; workspaceId: string }
type RunInput = {
  operationId: string
  projectKey: string
  workspaceId: string
  command: string
  baseRef?: string
}
type UsageInput = { projectKey: string; cursor?: string }

async function inspectWorkspace(ctx: Context, raw: unknown) {
  const { projectKey, workspaceId } = raw as InspectInput
  const state = await ctx.executionSnapshots.readState({ projectKey, workspaceId })
  if (state.state === 'git') {
    return {
      ready: !state.dirty && state.headOid !== null,
      headOid: state.headOid,
      dirtyCount: state.dirtyPaths.length
    }
  }
  return { ready: false, state }
}

async function runProbe(ctx: Context, raw: unknown) {
  const input = raw as RunInput
  const outcome = await ctx.executionSnapshots.run({
    operationId: input.operationId,
    projectKey: input.projectKey,
    workspaceId: input.workspaceId,
    baseRef: input.baseRef,
    command: input.command,
    timeoutSeconds: 30
  })
  if (outcome.status !== 'completed') {
    return { ok: false, reason: outcome.reason }
  }
  return {
    ok: outcome.exitCode === 0 && !outcome.timedOut && !outcome.sourceChanged,
    exitCode: outcome.exitCode,
    sourceChanged: outcome.sourceChanged,
    stdout: outcome.stdout
  }
}

async function summarizeUsage(ctx: Context, raw: unknown) {
  const { projectKey, cursor } = raw as UsageInput
  const page = await ctx.agentUsage.changes({ projectKey, cursor, limit: 50 })
  let totalMicros = 0n
  let complete = true
  for (const sample of page.items) {
    if (sample.micros === null || sample.quality !== 'reported') {
      complete = false
      continue
    }
    totalMicros += BigInt(sample.micros)
  }
  return {
    count: page.items.length,
    totalMicros: totalMicros.toString(),
    complete,
    cursor: page.cursor
  }
}

export default definePlugin({
  prepare(registry) {
    registry.command('probe.inspect', inspectWorkspace)
    registry.command('probe.run', runProbe)
    registry.command('probe.usage', summarizeUsage)
  }
})
