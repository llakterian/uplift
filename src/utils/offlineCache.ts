/**
 * Offline story cache.
 *
 * The app is a PWA, so it must show something useful with no network. Keep the
 * last successful feed in localStorage, keyed by version, and read it back when
 * a fetch fails. localStorage is used rather than IndexedDB because a page of
 * posts is a few hundred kilobytes and this keeps the read path synchronous and
 * dependency free.
 */

import type { FeedItem } from '../types'

const KEY = 'uplift_offline_feed_v1'
const MAX_ITEMS = 200

export interface OfflinePayload {
  savedAt: string
  items: FeedItem[]
}

export function saveOfflineFeed(items: FeedItem[]): void {
  if (typeof window === 'undefined' || !items.length) return
  try {
    const payload: OfflinePayload = { savedAt: new Date().toISOString(), items: items.slice(0, MAX_ITEMS) }
    window.localStorage.setItem(KEY, JSON.stringify(payload))
  } catch {
    // A full quota must never break a successful load.
  }
}

export function loadOfflineFeed(): OfflinePayload | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as OfflinePayload
    if (!parsed || !Array.isArray(parsed.items) || !parsed.items.length) return null
    return parsed
  } catch {
    return null
  }
}

export function clearOfflineFeed(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(KEY)
  } catch {
    // ignore
  }
}