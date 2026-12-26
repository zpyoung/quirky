import { registerRootComponent } from 'expo'
import { FreshStartScene } from './fresh-start-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={FreshStartScene} />)
