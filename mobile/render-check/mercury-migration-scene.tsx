import { useState } from 'react'
import { MERCURY_MIGRATION_CAPABILITY } from '../../src/shared/mercury-migration'
import { recordBotsCapability } from '../src/bots/bot-hosts'
import { MobileMercuryMigration } from '../src/bots/MobileMercuryMigration'
import { createMercuryMigrationRenderHost } from './mercury-migration-host'

const PREVIEW_HOST = 'render-check-preview-host'
const INTERRUPTED_HOST = 'render-check-interrupted-host'

recordBotsCapability(PREVIEW_HOST, [MERCURY_MIGRATION_CAPABILITY])
recordBotsCapability(INTERRUPTED_HOST, [MERCURY_MIGRATION_CAPABILITY])

/** Two paired hosts' migration panels: one in the preview you can decline, one whose migration
 *  stopped partway and that you move back to Claude. */
export function MercuryMigrationScene() {
  const [preview] = useState(() => createMercuryMigrationRenderHost('preview'))
  const [interrupted] = useState(() => createMercuryMigrationRenderHost('interrupted'))
  return (
    <>
      <MobileMercuryMigration hostId={PREVIEW_HOST} client={preview} connected />
      <MobileMercuryMigration hostId={INTERRUPTED_HOST} client={interrupted} connected />
    </>
  )
}
