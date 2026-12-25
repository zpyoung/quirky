import { registerRootComponent } from 'expo'
import { LiveRunsScene } from './live-runs-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={LiveRunsScene} />)
