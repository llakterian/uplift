import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'

/**
 * A stale service worker can serve an old bundle whose shape does not match
 * the API. The page renders nothing and the console shows a TypeError inside
 * the React render tree, so the user is stuck. One reload with a cache busting
 * query clears it, and the guard only fires once so it cannot loop.
 */
const RELOAD_KEY = 'uplift_stale_bundle_reload'
let reloaded = false
try {
  reloaded = sessionStorage.getItem(RELOAD_KEY) === '1'
} catch {
  reloaded = false
}

try {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
} catch (error) {
  if (!reloaded) {
    try {
      sessionStorage.setItem(RELOAD_KEY, '1')
    } catch {
      // storage unavailable
    }
    const separator = location.search ? '&' : '?'
    location.replace(location.pathname + location.search + separator + 'stale=1')
  } else {
    throw error
  }
}