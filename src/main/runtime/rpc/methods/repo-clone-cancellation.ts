import { RepoCloneCancel, RepoCloneCancellable } from '../../../../shared/rpc-contract/repo-params'
import { defineMethod, type RpcContext } from '../core'
import { projectRepoVisibilityForClient } from '../repo-visibility-projection'

class CloneCancelled extends Error {}

type ActiveClone = { abort: AbortController; sealed: boolean; finished: Promise<boolean> }
const clones = new WeakMap<RpcContext['runtime'], Map<string, ActiveClone>>()

function cloneKey(context: Pick<RpcContext, 'pairedDeviceId'>, operationId: string): string {
  if (!context.pairedDeviceId) {
    throw new Error('A paired device is required to manage this clone.')
  }
  return JSON.stringify([context.pairedDeviceId, operationId])
}

export const REPO_CLONE_CANCELLATION_METHODS = [
  defineMethod({
    name: 'repo.cloneCancellable',
    permission: 'workspace',
    params: RepoCloneCancellable,
    handler: async ({ url, destination, operationId }, context) => {
      const key = cloneKey(context, operationId)
      let active = clones.get(context.runtime)
      if (!active) {
        active = new Map()
        clones.set(context.runtime, active)
      }
      if (active.has(key)) {
        throw new Error('A clone is already running for this request.')
      }
      const { promise: finished, resolve: complete } = Promise.withResolvers<boolean>()
      const operation = { abort: new AbortController(), sealed: false, finished }
      active.set(key, operation)
      let cancelled = false
      try {
        const repo = await context.runtime.cloneRepo(url, destination, undefined, {
          signal: operation.abort.signal,
          seal: () => {
            operation.sealed = true
          }
        })
        return { repo: projectRepoVisibilityForClient(repo, context) }
      } catch (error) {
        if (error instanceof CloneCancelled) {
          cancelled = true
          return { cancelled: true }
        }
        throw error
      } finally {
        active.delete(key)
        complete(cancelled)
      }
    }
  }),
  defineMethod({
    name: 'repo.cloneCancel',
    permission: 'workspace',
    params: RepoCloneCancel,
    handler: async ({ operationId }, context) => {
      const operation = clones.get(context.runtime)?.get(cloneKey(context, operationId))
      if (!operation || operation.sealed) {
        return { cancelled: false }
      }
      operation.abort.abort(new CloneCancelled('Clone cancelled.'))
      return { cancelled: await operation.finished }
    }
  })
] as const
