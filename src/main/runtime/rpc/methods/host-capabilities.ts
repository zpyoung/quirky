import { defineMethod } from '../core'

export const HOST_CAPABILITY_METHODS = [
  defineMethod({
    name: 'host.platform',
    permission: 'workspace',
    params: null,
    handler: async () => ({ platform: process.platform })
  }),
  defineMethod({
    name: 'host.gitBash.isAvailable',
    permission: 'workspace',
    params: null,
    handler: async () => false
  })
]
