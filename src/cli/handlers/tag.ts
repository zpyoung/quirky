import {
  WORKTREE_TAG_COLORS,
  isWorktreeTagColor,
  normalizeTagName,
  type WorktreeTag,
  type WorktreeTagColor
} from '../../shared/worktree-tags/worktree-tag-types'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime-client'

type TagMethod =
  | 'worktreeTag.list'
  | 'worktreeTag.create'
  | 'worktreeTag.update'
  | 'worktreeTag.delete'

// Why: hosts from before tags return a bare method_not_found, which reads as a Quirky bug.
async function callTag<TResult>(
  client: HandlerContext['client'],
  method: TagMethod,
  params?: unknown
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    return await client.call<TResult>(method, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Quirky host does not support tags yet. Update Quirky on the execution host.'
      )
    }
    throw error
  }
}

function parseColor(value: string, allowGrey: boolean): WorktreeTagColor | null {
  if (allowGrey && value.toLowerCase() === 'grey') {
    return null
  }
  const color = value.toLowerCase()
  if (isWorktreeTagColor(color)) {
    return color
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `Unknown color "${value}". Use one of: ${WORKTREE_TAG_COLORS.join(', ')}${allowGrey ? ', grey' : ''}.`
  )
}

function formatTag(tag: WorktreeTag): string {
  return `${tag.name}\t${tag.color ?? 'grey'}`
}

export const TAG_HANDLERS: Record<string, CommandHandler> = {
  'tag list': async ({ client, json }) => {
    const result = await callTag<{ tags: WorktreeTag[] }>(client, 'worktreeTag.list')
    printResult(result, json, ({ tags }) =>
      tags.length ? tags.map(formatTag).join('\n') : 'No tags.'
    )
  },
  'tag create': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const colorFlag = flags.get('color')
    const color = typeof colorFlag === 'string' ? parseColor(colorFlag, false) : undefined
    try {
      const result = await callTag<{ tag: WorktreeTag }>(client, 'worktreeTag.create', {
        name,
        color
      })
      printResult(result, json, ({ tag }) => `created\t${formatTag(tag)}`)
    } catch (error) {
      if (!(error instanceof RuntimeClientError) || error.code !== 'tag_exists') {
        throw error
      }
      const existing = await callTag<{ tags: WorktreeTag[] }>(client, 'worktreeTag.list')
      const tag = existing.result.tags.find(
        (entry) => normalizeTagName(entry.name) === normalizeTagName(name)
      )
      printResult(
        { ...existing, result: { tag, existed: true } },
        json,
        () => `exists\t${tag ? formatTag(tag) : name}`
      )
    }
  },
  'tag color': async ({ flags, client, json }) => {
    const result = await callTag<{ tag: WorktreeTag }>(client, 'worktreeTag.update', {
      name: getRequiredStringFlag(flags, 'name'),
      color: parseColor(getRequiredStringFlag(flags, 'color'), true)
    })
    printResult(result, json, ({ tag }) => formatTag(tag))
  },
  'tag delete': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const result = await callTag<{ removedFrom: number }>(client, 'worktreeTag.delete', { name })
    printResult(result, json, ({ removedFrom }) => `deleted\t${name}\tremoved from ${removedFrom}`)
  }
}
