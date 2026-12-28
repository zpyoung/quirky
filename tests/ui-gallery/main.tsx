import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { TooltipProvider } from '../../src/renderer/src/components/ui/tooltip'
import { GalleryApp } from './GalleryApp'

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('UI gallery root element not found.')
}

createRoot(rootElement).render(
  <StrictMode>
    <TooltipProvider delayDuration={400}>
      <GalleryApp />
    </TooltipProvider>
  </StrictMode>
)
