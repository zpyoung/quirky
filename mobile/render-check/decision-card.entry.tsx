import { registerRootComponent } from 'expo'
import { DecisionCardScene } from './decision-card-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={DecisionCardScene} />)
