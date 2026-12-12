import { z } from 'zod'
import type { WorkspaceKey } from '../folder-workspace-types'
import { isWorkspaceKey } from '../workspace-scope'
import { workstreamSchema } from './workstream-schema'

export const workspaceKeyParam = z.custom<WorkspaceKey>(
  (value) => typeof value === 'string' && isWorkspaceKey(value),
  { message: 'invalid workspace key' }
)

export const workstreamResult = z.object({ workstream: workstreamSchema })
// orchestrator-facing calls omit id and resolve it from the verified caller session
export const optionalIdParam = z.string().optional()
