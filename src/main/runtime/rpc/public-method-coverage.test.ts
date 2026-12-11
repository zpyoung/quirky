import { describe, expect, it } from 'vitest'
import { RPC_PARAMS_BY_METHOD } from '../../../shared/rpc-contract/rpc-params-catalog.generated'
import {
  METHOD_CLASSIFICATION,
  classifyMethod
} from '../../../shared/public-rpc/method-classification'
import { PUBLIC_METHOD_SPECS } from '../../../shared/public-rpc/public-methods'
import type { RpcAnyMethodDeclaration } from './core'
import { ALL_RPC_METHODS } from './methods'
import { SIDEBAR_INPUT_METHODS } from './methods/sidebar-inputs'
import { LAYOUT_APPLY_METHODS, LAYOUT_VIEW_REPORT_METHODS } from './methods/workspace-layout'

// Both layout-owner and sidebar-inputs build variants, so a method only one variant registers is
// still classified.
const methodGroups: readonly (readonly RpcAnyMethodDeclaration[])[] = [
  ALL_RPC_METHODS,
  LAYOUT_APPLY_METHODS,
  LAYOUT_VIEW_REPORT_METHODS,
  SIDEBAR_INPUT_METHODS
]
const EVERY_METHOD_NAME = new Set<string>()
for (const methods of methodGroups) {
  for (const { name } of methods) {
    EVERY_METHOD_NAME.add(name)
  }
}

describe('public method coverage', () => {
  it('classifies every registered method', () => {
    const unclassified = [...EVERY_METHOD_NAME].filter((name) => classifyMethod(name) === undefined)
    expect(unclassified.toSorted()).toEqual([])
  })

  it('has no classification entry for a method that does not exist', () => {
    const stale = Object.keys(METHOD_CLASSIFICATION).filter((name) => !EVERY_METHOD_NAME.has(name))
    expect(stale.toSorted()).toEqual([])
  })

  it('backs every public spec with a registered method and the method own params schema', () => {
    const paramsByMethod: Readonly<Record<string, unknown>> = RPC_PARAMS_BY_METHOD
    for (const spec of PUBLIC_METHOD_SPECS) {
      expect(EVERY_METHOD_NAME.has(spec.method), `${spec.method} is not registered`).toBe(true)
      if (Object.hasOwn(paramsByMethod, spec.method)) {
        expect(spec.params, `${spec.method} params`).toBe(paramsByMethod[spec.method])
      }
    }
  })

  it('gives every public command a distinct cliPath', () => {
    const seen = new Map<string, string>()
    const collisions: string[] = []
    for (const spec of PUBLIC_METHOD_SPECS) {
      const key = spec.cliPath.join(' ')
      const other = seen.get(key)
      if (other !== undefined) {
        collisions.push(`${key}: ${other} and ${spec.method}`)
      }
      seen.set(key, spec.method)
    }
    expect(collisions).toEqual([])
  })

  it.each([
    ['worktree.rm', 'workspace-delete'],
    ['worktree.forceDeleteBranch', 'workspace-delete'],
    ['repo.rm', 'workspace-delete'],
    ['terminal.stop', 'workspace-delete'],
    ['terminal.closeAll', 'workspace-delete'],
    ['files.writeBase64', 'file-overwrite-delete'],
    ['files.rename', 'file-overwrite-delete'],
    ['automation.delete', 'workspace-delete'],
    ['orchestration.reset', 'workspace-delete'],
    ['skills.delete', 'file-overwrite-delete'],
    ['accounts.removeClaude', 'workspace-delete'],
    ['accounts.removeCodex', 'workspace-delete'],
    ['accounts.removeData', 'workspace-delete'],
    ['accounts.antigravityRemove', 'workspace-delete'],
    ['browser.profileDelete', 'workspace-delete'],
    ['linear.commentDelete', 'workspace-delete']
  ])('marks the legacy method %s destructive so quirky rpc gates it', (method, category) => {
    expect(classifyMethod(method)).toMatchObject({
      kind: 'legacy-cli',
      destructive: { category }
    })
  })
})

describe('unstable methods that delete data', () => {
  it.each(['projectGroup.delete', 'github.project.deleteIssueCommentBySlug'])(
    'marks %s destructive so quirky rpc gates it',
    (method) => {
      expect(classifyMethod(method)).toMatchObject({
        kind: 'unstable',
        destructive: { category: 'workspace-delete' }
      })
    }
  )

  it.each([
    'git.scmMutate',
    'git.switchLocalBranch',
    'git.updatePausedOperation',
    'git.folderScmMutate',
    'git.graphCommitAction'
  ])('treats %s as a destructive Git operation', (method) => {
    expect(classifyMethod(method)).toMatchObject({
      kind: 'unstable',
      destructive: { category: 'file-overwrite-delete' }
    })
  })
})
