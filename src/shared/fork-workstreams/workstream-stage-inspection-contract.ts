import { z } from 'zod'
import type { WorkspaceKey } from '../folder-workspace-types'
import { workspaceKeyParam } from './workstream-rpc-contract'

export const workstreamStageInspectParams = z.discriminatedUnion('operation', [
  z.strictObject({ id: z.string().min(1), operation: z.literal('members') }),
  z.strictObject({
    id: z.string().min(1),
    operation: z.literal('directory'),
    member: workspaceKeyParam,
    path: z.string().max(4096)
  }),
  z.strictObject({
    id: z.string().min(1),
    operation: z.literal('file'),
    member: workspaceKeyParam,
    path: z.string().min(1).max(4096)
  })
])
export type WorkstreamStageInspectParams = z.infer<typeof workstreamStageInspectParams>
export type WorkstreamStageInspectResult =
  | { kind: 'members'; members: { workspaceKey: WorkspaceKey; branch: string | null }[] }
  | {
      kind: 'directory'
      entries: { name: string; kind: 'directory' | 'file' }[]
      truncated: boolean
    }
  | { kind: 'file'; content: string }
