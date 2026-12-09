import type { ContextBridge } from 'electron'
import {
  installBrowserGuestSharedWorkerGuard as guard,
  PRELOAD_BROWSER_SHARED_WORKER_POISONED_CHANNEL
} from './browser/workers/browser-guest-shared-worker-guard'

// Registered only after a guest noopener popup marks its StoragePartition is_guest=true.
const swKey = Symbol.for(PRELOAD_BROWSER_SHARED_WORKER_POISONED_CHANNEL)
Object.defineProperty(globalThis, swKey, { configurable: true, value: true })
const { contextBridge }: { contextBridge: ContextBridge } = require('electron')
contextBridge.executeInMainWorld({ func: guard, args: [() => true] })
