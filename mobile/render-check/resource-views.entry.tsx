import { registerRootComponent } from 'expo'
import { RenderCheckRoot } from './render-check-root'
import { ResourceViewsScene } from './resource-views-scene'

registerRootComponent(() => <RenderCheckRoot scene={ResourceViewsScene} />)
