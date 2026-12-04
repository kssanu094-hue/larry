import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Ctrl+wheel and touchpad pinch (which the WebView sends as Ctrl+wheel) zoom the whole
// app unless cancelled. The PDF viewer handles them as page zoom; cancel them everywhere
// else (toolbars, side panel, dialogs) so the interface itself never zooms.
window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
