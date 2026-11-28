import React from 'react'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/base.css'
import './styles/mini.css'
import Mini from './MiniApp'

createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <Mini />
  </React.StrictMode>,
)
