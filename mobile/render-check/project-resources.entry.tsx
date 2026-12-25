import { registerRootComponent } from 'expo'
import { ProjectResourcesScene } from './project-resources-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={ProjectResourcesScene} />)
