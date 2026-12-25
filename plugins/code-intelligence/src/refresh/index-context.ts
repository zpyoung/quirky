import type { Context } from '@quirky/plugin-sdk'

/** The only parts of the host this plugin uses. */
export type IndexContext = Pick<
  Context,
  | 'approvedRequirements'
  | 'contracts'
  | 'invocation'
  | 'jobs'
  | 'ownerApprovals'
  | 'profile'
  | 'projects'
  | 'sourceSnapshots'
>
