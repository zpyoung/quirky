import { registerRootComponent } from 'expo'
import { NeedsYouDeliveryScene } from './needs-you-delivery-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={NeedsYouDeliveryScene} />)
