import { LIVE_RESOURCE_READS } from '../../shared/plugins/live-resources'

/** The host methods that a command declared read-only may call. */
export const READ_ONLY_HOST_CALLS: readonly string[] = [
  'storage.get',
  'storage.keys',
  'availability.check',
  'botItems.list',
  'repositoryReviews.inspect',
  'executionSnapshots.readState',
  'agentUsage.changes',
  'agentUsage.session',
  'sourceSnapshots.open',
  'sourceSnapshots.list',
  'sourceSnapshots.read',
  'sourceSnapshots.close',
  'fileReferences.inspect',
  ...LIVE_RESOURCE_READS,
  'workspaces.inspect',
  'workspaces.readFile',
  'sessions.inspect',
  'sessions.agents',
  'sessions.list',
  'executionLeases.status',
  'ownerApprovals.changes',
  'projects.catalog',
  'profile.directory',
  'records.get',
  'records.list',
  'agents.completed',
  'agents.inspect'
]
