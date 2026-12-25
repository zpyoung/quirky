import { SAVED_BUILD_ADDRESS } from './live-resources-fixtures.js'

const { provider, type, key } = SAVED_BUILD_ADDRESS

/** Data only, so the host and every plugin that applies a task policy run the same case. */
export const TASK_RESOURCES = {
  onDemand: { resource: { provider, type, key } },
  frozen: {
    resource: { ...SAVED_BUILD_ADDRESS, key: 'bld_release' },
    fields: ['status'],
    at: { schema: 1, epoch: 'e1', revision: 3 }
  },
  hidden: { resource: { provider, type, key: 'bld_zebra' } },
  hiddenMarker: 'zebra'
}
