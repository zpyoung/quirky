import { definePlugin } from '@quirky/plugin-sdk'

export default definePlugin({
  prepare(registry) {
    registry.command('probe.exercise', async (ctx, rawInput) => {
      const input = rawInput as { projectKey: string; workspaceId: string; operationId: string }
      const inspected = await ctx.workspaces.inspect({
        projectKey: input.projectKey,
        workspaceId: input.workspaceId
      })
      const lease = await ctx.executionLeases.acquire({
        operationId: `${input.operationId}-lease`,
        projectKey: input.projectKey,
        leaseId: `lease-${input.operationId}`,
        allowedWorkspaceIds: [input.workspaceId],
        maxConcurrentWorkers: 1,
        ttlMs: 60_000,
        allowExpansion: false
      })
      if (lease.status !== 'acquired') {
        return { ok: false, stage: 'lease', lease }
      }
      const session = await ctx.sessions.launch({
        operationId: `${input.operationId}-session`,
        projectKey: input.projectKey,
        workspaceId: input.workspaceId,
        agent: 'claude',
        prompt: 'Check build status',
        leaseId: lease.lease.leaseId
      })
      const approval = await ctx.ownerApprovals.submit({
        operationId: `${input.operationId}-approval`,
        projectKey: input.projectKey,
        correlationId: `corr-${input.operationId}`,
        question: 'Proceed with release candidate?',
        options: [
          { id: 'yes', label: 'Proceed' },
          { id: 'no', label: 'Hold' }
        ]
      })
      await ctx.executionLeases.release({
        projectKey: input.projectKey,
        leaseId: lease.lease.leaseId
      })
      return { ok: true, inspected, lease, session, approval }
    })
  }
})
