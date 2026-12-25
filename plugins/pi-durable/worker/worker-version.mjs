import worker from '../package.json' with { type: 'json' }

export const WORKER_VERSION = worker.version
export const LIBRARY_VERSION = worker.dependencies['@earendil-works/pi-durable']
