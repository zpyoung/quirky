import type {
  BrowserClientHostedPageInventory,
  BrowserClientHostCommandEvent
} from '../../shared/browser-client-host-protocol'
import { sameBrowserClientPageAuthority } from './browser-client-host-command-authority'
import { assertBrowserClientPageCommandNotAborted } from './browser-client-page-command-admission'
import { BrowserClientPageCommandError } from './browser-client-page-command-failure'
import type { BrowserClientPageSavedHistory } from './browser-client-page-saved-history'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'
import { updateBrowserClientPageInventoryCurrentUrl } from './browser-client-page-inventory'

export type DiscardedClientPage = {
  generation: number
  inventory: BrowserClientHostedPageInventory
  createEvent: BrowserClientHostCommandEvent
  route: Pick<BrowserClientRetainedPage['route'], 'key' | 'executionHostIdentity'>
  partition: string
  history: BrowserClientPageSavedHistory
  metadataRevision: number
  freeing: Promise<void>
  waking: {
    controller: AbortController
    promise: Promise<void>
    event: BrowserClientHostCommandEvent
  } | null
  rendererEpochCurrent: boolean
  retiring: boolean
}

export function saveDiscardedClientPage(
  page: BrowserClientRetainedPage,
  history: BrowserClientPageSavedHistory,
  cleanup: () => Promise<void>
): DiscardedClientPage | null {
  const current = history.entries[history.index]
  if (!current) {
    return null
  }
  return {
    generation: page.generation,
    inventory: {
      ...updateBrowserClientPageInventoryCurrentUrl(page.inventory, current.url),
      discarded: true
    },
    route: { key: page.route.key, executionHostIdentity: page.route.executionHostIdentity },
    partition: page.registration.partition,
    createEvent: page.createEvent,
    metadataRevision: page.metadataRevision,
    history,
    freeing: Promise.resolve().then(cleanup),
    waking: null,
    rendererEpochCurrent: true,
    retiring: false
  }
}

type Wake = (
  page: DiscardedClientPage,
  event?: BrowserClientHostCommandEvent,
  signal?: AbortSignal
) => Promise<void>

/** True when the logical record itself handled the command; other commands go to the live guest. */
export async function prepareDiscardedClientPageCommand(
  page: DiscardedClientPage,
  event: BrowserClientHostCommandEvent,
  signal: AbortSignal,
  wake: Wake,
  retire: (browserPageId: string, generation: number) => Promise<boolean>
): Promise<boolean> {
  const { command } = event
  if (command.type === 'closePage') {
    if (
      event.pageHostGeneration !== command.targetAuthority.pageHostGeneration ||
      !sameBrowserClientPageAuthority(page.inventory, command.targetAuthority) ||
      !(await retire(event.browserPageId, event.pageHostGeneration))
    ) {
      throw new BrowserClientPageCommandError('browser_client_page_reconciliation_authority_stale')
    }
    return true
  }
  if (command.type === 'reclaimPage') {
    if (
      event.authorityRuntimeId !== page.inventory.authorityRuntimeId ||
      !sameBrowserClientPageAuthority(page.inventory, command.previousAuthority) ||
      command.browserProfileId !== page.inventory.browserProfileId ||
      command.executionHostKey !== page.inventory.executionHostKey
    ) {
      throw new BrowserClientPageCommandError('browser_client_page_reconciliation_authority_stale')
    }
    const original = page.createEvent.command
    if (original.type !== 'createPage') {
      throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
    }
    await wake(
      page,
      {
        ...event,
        command: { ...original, workspaceId: command.workspaceId ?? original.workspaceId }
      },
      signal
    )
    return true
  }
  if (command.type !== 'createPage' && command.type !== 'restorePage') {
    if (!sameBrowserClientPageAuthority(page.inventory, event)) {
      throw new BrowserClientPageCommandError('browser_client_page_generation_stale')
    }
    await wake(page)
    assertBrowserClientPageCommandNotAborted(signal)
  }
  return false
}

export function wakeDiscardedClientPage(
  page: DiscardedClientPage,
  event: BrowserClientHostCommandEvent,
  recreate: (signal: AbortSignal, priorMetadataRevision: number) => Promise<void>,
  reclaimSignal?: AbortSignal
): Promise<void> {
  if (page.retiring) {
    throw new BrowserClientPageCommandError('browser_client_page_generation_stale')
  }
  if (page.waking) {
    if (!sameBrowserClientPageAuthority(page.waking.event, event)) {
      throw new BrowserClientPageCommandError('browser_client_page_reconciliation_authority_stale')
    }
    return page.waking.promise
  }
  const controller = new AbortController()
  const abortReclaim = (): void => controller.abort()
  reclaimSignal?.addEventListener('abort', abortReclaim, { once: true })
  const promise = page.freeing
    .then(() => {
      assertBrowserClientPageCommandNotAborted(controller.signal)
      return recreate(
        controller.signal,
        page.generation === event.pageHostGeneration ? page.metadataRevision : 0
      )
    })
    .finally(() => {
      reclaimSignal?.removeEventListener('abort', abortReclaim)
      page.waking = null
    })
  page.waking = { controller, promise, event }
  return promise
}
