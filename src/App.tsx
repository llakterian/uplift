import { useState, useEffect, useCallback } from 'react'
import { HashRouter, Routes, Route, Navigate, NavLink } from 'react-router-dom'
import {
  LayoutGrid, Bookmark, Settings as SettingsIcon, Users, Search, Plus,
  MessageCircle, Code2, Rss, ShieldCheck
} from 'lucide-react'
import InstallBanner from './components/InstallBanner'
import FeedPage from './pages/FeedPage'
import BookmarksPage from './pages/BookmarksPage'
import SettingsPage from './pages/SettingsPage'
import CirclePage from './pages/CirclePage'
import ExplorePage from './pages/ExplorePage'
import BottomNav from './components/layout/BottomNav'
import { DEFAULT_PREFS, UserPreferences } from './types'
import { Language } from './services/api'
import { AuthUser, fetchSessionUser, logout as logoutSession } from './services/auth'
import { addServerBookmark, fetchServerBookmarkIds, getBookmarkPayload, removeServerBookmark } from './services/api'
import type { FeedMeta } from './services/api'
import type { LucideIcon } from 'lucide-react'

const RECENT_KEY = 'uplift_recent_searches'
const HEALTH_KEY = 'uplift_feed_meta'

function loadRecentSearches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 5) : []
  } catch {
    return []
  }
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem('uplift_prefs')
    if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw) }
  } catch { }
  return DEFAULT_PREFS
}

function savePrefs(prefs: UserPreferences) {
  try {
    localStorage.setItem('uplift_prefs', JSON.stringify(prefs))
  } catch { }
}

const NAV_ITEMS = [
  { to: '/', label: 'Home', icon: LayoutGrid },
  { to: '/explore', label: 'Explore', icon: Search },
  { to: '/circle', label: 'Circle', icon: Users },
  { to: '/bookmarks', label: 'Bookmarks', icon: Bookmark },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
]

export default function App() {
  const [prefs, setPrefs] = useState<UserPreferences>(loadPrefs)
  const [lang, setLang] = useState<Language>(() => {
    const savedLang = localStorage.getItem('uplift_lang')
    return (savedLang === 'en' || savedLang === 'sw') ? savedLang : 'en'
  })
  const [session, setSession] = useState<AuthUser | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [recentSearches, setRecentSearches] = useState<string[]>(loadRecentSearches)
  const [health, setHealth] = useState<FeedMeta | null>(null)

  useEffect(() => {
    const root = document.documentElement
    if (prefs.theme === 'dark') {
      root.classList.add('dark')
    } else if (prefs.theme === 'light') {
      root.classList.remove('dark')
    } else {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      mq.matches ? root.classList.add('dark') : root.classList.remove('dark')
    }
  }, [prefs.theme])

  useEffect(() => { savePrefs(prefs) }, [prefs])
  useEffect(() => { localStorage.setItem('uplift_lang', lang) }, [lang])

  // "/" focuses the search box from anywhere, Escape clears it. Both are the
  // conventions every reader already knows, and neither needs a settings page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (e.key === '/' && !typing) {
        e.preventDefault()
        document.getElementById('uplift-search')?.focus()
        return
      }
      if (e.key === 'Escape' && !typing && searchQuery) {
        setSearchQuery('')
        document.getElementById('uplift-search')?.blur()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [searchQuery])

  // Keep the last few distinct searches, most recent first.
  useEffect(() => {
    const term = searchQuery.trim()
    if (term.length < 2) return
    const id = setTimeout(() => {
      setRecentSearches(prev => {
        const next = [term, ...prev.filter(t => t !== term)].slice(0, 5)
        try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch { /* quota */ }
        return next
      })
    }, 900)
    return () => clearTimeout(id)
  }, [searchQuery])

  // Feed health comes from the same response the feed page renders.
  useEffect(() => {
    const read = () => {
      try {
        const raw = localStorage.getItem(HEALTH_KEY)
        setHealth(raw ? JSON.parse(raw) as FeedMeta : null)
      } catch { setHealth(null) }
    }
    read()
    window.addEventListener('uplift:feed-meta', read)
    return () => window.removeEventListener('uplift:feed-meta', read)
  }, [])

  // Restore the session from the stored token on load.
  useEffect(() => {
    fetchSessionUser().then(user => {
      setSession(user)
      if (user) {
        // Merge server-side bookmarks into the local list.
        fetchServerBookmarkIds().then(ids => {
          if (!ids || ids.length === 0) return
          setPrefs(p => ({
            ...p,
            bookmarkedIds: Array.from(new Set([...p.bookmarkedIds, ...ids])),
          }))
        })
      }
    })
  }, [])

  const isDark = prefs.theme === 'dark' || (prefs.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)

  const toggleDark = () => {
    setPrefs(p => ({ ...p, theme: p.theme === 'dark' ? 'light' : 'dark' }))
  }

  const setPositivity = (v: number) =>
    setPrefs(p => ({ ...p, positivityFilter: v }))

  const setCategories = (c: string[]) =>
    setPrefs(p => ({ ...p, selectedCategories: c }))

  const toggleBookmark = useCallback((id: string) => {
    setPrefs(p => {
      const isBookmarked = p.bookmarkedIds.includes(id)
      const bookmarkedIds = isBookmarked
        ? p.bookmarkedIds.filter(b => b !== id)
        : [...p.bookmarkedIds, id]

      // Keep the server copy in sync when signed in. The local list stays the
      // source of truth for the UI so it works offline.
      if (session) {
        if (isBookmarked) {
          removeServerBookmark(id)
        } else {
          const item = getBookmarkPayload(id)
          if (item) addServerBookmark(item)
        }
      }

      return { ...p, bookmarkedIds }
    })
  }, [session])

  const handleLogout = async () => {
    await logoutSession()
    setSession(null)
  }

  return (
    <HashRouter>
      <div className="bg-[var(--bg)] min-h-screen text-[var(--text-primary)]">
        <div className="app-container">
          {/* Desktop Left Navigation: X-style */}
          <aside className="sidebar-desktop">
            {/* Uplift Logo */}
            <NavLink to="/" className="nav-item logo-item" style={{ marginTop: 4 }}>
              <div className="w-8 h-8 rounded-md overflow-hidden flex items-center justify-center" style={{ background: 'var(--bg-muted)' }}>
                <img src="/favicon.svg" alt="Uplift" className="w-6 h-6" />
              </div>
            </NavLink>

            {/* Navigation items */}
            {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                className={({ isActive }: { isActive: boolean }) =>
                  `nav-item ${isActive ? 'active' : ''}`
                }
                title={label}
              >
                {({ isActive }: { isActive: boolean }) => (
                  <Icon size={22} strokeWidth={isActive ? 2.3 : 1.8} />
                )}
              </NavLink>
            ))}

            {/* Post/Amplify Button */}
            <button 
              className="sidebar-tweet-btn"
              title="Amplify"
              onClick={() => {
                const url = `https://x.com/intent/tweet?text=${encodeURIComponent('Sharing positive vibes from Uplift! 🚀 #UpliftCircle #Kenya')}`
                window.open(url, '_blank')
              }}
            >
              <Plus size={22} strokeWidth={2.5} />
            </button>

            {/* Profile, session avatar */}
            <button
              className="sidebar-tweet-btn"
              style={{ background: 'transparent', marginTop: 0 }}
              title={session ? session.email : 'Sign in'}
              onClick={() => { window.location.hash = '#/settings' }}
            >
              <div className="w-9 h-9 rounded-full overflow-hidden bg-[var(--bg-muted)] flex items-center justify-center" style={{ border: '2px solid var(--border)' }}>
                <span className="text-sm font-bold text-[var(--text-muted)]">
                  {session ? session.email.charAt(0).toUpperCase() : 'U'}
                </span>
              </div>
            </button>
          </aside>

          {/* Main Content Area */}
          <main className="main-content">
            <Routes>
              <Route
                path="/"
                element={
                  <FeedPage
                    positivityFilter={prefs.positivityFilter}
                    onPositivityFilterChange={setPositivity}
                    selectedCategories={prefs.selectedCategories}
                    onCategoriesChange={setCategories}
                    bookmarks={prefs.bookmarkedIds}
                    onToggleBookmark={toggleBookmark}
                    lang={lang}
                    searchQuery={searchQuery}
                    onSearchClear={() => setSearchQuery('')}
                  />
                }
              />
              <Route
                path="/explore"
                element={<ExplorePage lang={lang} />}
              />
              <Route
                path="/circle"
                element={<CirclePage />}
              />
              <Route
                path="/bookmarks"
                element={
                  <BookmarksPage
                    bookmarks={prefs.bookmarkedIds}
                    onToggleBookmark={toggleBookmark}
                  />
                }
              />
              <Route
                path="/settings"
                element={
                  <SettingsPage
                    darkMode={isDark}
                    onToggleDark={toggleDark}
                    positivityFilter={prefs.positivityFilter}
                    onPositivityFilterChange={setPositivity}
                    lang={lang}
                    onLangChange={setLang}
                    session={session}
                    onSessionChange={setSession}
                    onLogout={handleLogout}
                  />
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>

            {/* Mobile bottom nav spacer */}
            <div className="lg:hidden" style={{ height: 56 }} />
          </main>

          {/* Right sidebar, trending / verified sources */}
          <aside className="hidden lg:block" style={{ width: 350, flexShrink: 0 }}>
            <div className="fixed" style={{ width: 350, padding: '12px 24px 0 24px' }}>
              {/* Search bar */}
              <div className="relative mb-4">
                <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
                <div className="search-wrap">
                  <input
                    id="uplift-search"
                    type="text"
                    placeholder="Search feeds..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full bg-[var(--bg-muted)] border-none rounded-full py-2.5 pl-11 pr-14 text-[var(--text-primary)] text-[15px] focus:outline-none focus:ring-1 focus:ring-[var(--brand-x)] focus:bg-[var(--bg)] transition-colors"
                    style={{ fontFamily: "'Inter', 'Inter Fallback', -apple-system, sans-serif" }}
                  />
                  {!searchQuery && <span className="search-kbd">/ to search</span>}
                </div>
                {/* Recent searches, shown above the fold and one tap away */}
                {recentSearches.length > 0 && !searchQuery && (
                  <div className="recent-searches">
                    {recentSearches.map(term => (
                      <button
                        key={term}
                        className="recent-chip"
                        onClick={() => setSearchQuery(term)}
                      >
                        {term}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Verified Sources box */}
              <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid var(--border)', background: 'var(--bg-muted)' }}>
                <h2 className="font-bold text-xl px-4 pt-3 pb-2" style={{ letterSpacing: '-0.02em' }}>Verified Sources</h2>
                <div className="flex flex-col">
                  {([
                    { name: 'Reddit Positive', handle: 'r/UpliftingNews', url: 'https://reddit.com/r/UpliftingNews', icon: MessageCircle, key: 'reddit' },
                    { name: 'Dev.to High-Value', handle: 'dev.to', url: 'https://dev.to', icon: Code2, key: 'devto' },
                    { name: 'RSS Global Uplift', handle: 'rss feed', url: '#', icon: Rss, key: 'rss' },
                  ] as Array<{ name: string; handle: string; url: string; icon: LucideIcon; key: string }>)
                    .map(src => ({ ...src, count: health?.bySource?.[src.key] }))
                    .map((src, i) => (
                    <a
                      key={i}
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-3 px-4 py-3 hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      style={{ textDecoration: 'none', color: 'var(--text-primary)' }}
                    >
                      <div className={`source-mark${typeof src.count === 'number' && src.count === 0 ? ' is-off' : ''}`}>
                        <src.icon size={18} strokeWidth={1.8} />
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-[15px] truncate flex items-center gap-1.5">
                          {src.name}
                          <ShieldCheck size={13} style={{ color: 'var(--brand-x)' }} />
                        </div>
                        <div className="text-[13px] text-[var(--text-muted)]">
                          {src.handle} · {typeof src.count === 'number' ? `${src.count} stories` : 'status unknown'}
                        </div>
                      </div>
                    </a>
                  ))}
                </div>
              </div>
            </div>
          </aside>
        </div>

        {/* Mobile bottom navigation */}
        <BottomNav />

        {/* PWA install prompt */}
        <InstallBanner />
      </div>
    </HashRouter>
  )
}