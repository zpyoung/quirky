import { z } from 'zod'
import { OptionalFiniteNumber, OptionalString } from './rpc-param-primitives'

/** A view's id, or its name when only one view has it. */
const WorkspaceViewSelector = z.string().trim().min(1, 'Missing view')

export const WorkspaceViewShowParams = z.object({ view: WorkspaceViewSelector })

export const WorkspaceViewWorktreesParams = z.object({
  view: WorkspaceViewSelector,
  repo: OptionalString,
  limit: OptionalFiniteNumber
})
