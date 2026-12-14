import { registerRootComponent } from 'expo'
import { MercuryLearningScene } from './mercury-learning-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={MercuryLearningScene} />)
