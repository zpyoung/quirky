import { registerRootComponent } from 'expo'
import { DelegationScene } from './delegation-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={DelegationScene} />)
