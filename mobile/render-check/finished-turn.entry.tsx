import { registerRootComponent } from 'expo'
import { FinishedTurnScene } from './finished-turn-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={FinishedTurnScene} />)
