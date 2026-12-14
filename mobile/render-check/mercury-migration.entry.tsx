import { registerRootComponent } from 'expo'
import { MercuryMigrationScene } from './mercury-migration-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={MercuryMigrationScene} />)
