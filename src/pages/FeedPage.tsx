import { useState, useEffect, useCallback, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { RefreshCw, Heart, Sparkles, X, Loader2 } from 'lucide-react'
import FeedCard from '../components/FeedCard'
import FeedCardSkeleton from '../components/FeedCardSkeleton'
import ImageLightbox from '../components/ImageLightbox'
import PositivitySlider from '../components/PositivitySlider'
import CategoryFilter from '../components/CategoryFilter'
import { fetchFeed, fetchDailyDigest, fetchAIDeepDive, Language } from '../services/api'
import { FeedItem } from '../types'
import { WifiOff } from 'lucide-react'
import { sanitizeHtml } from '../utils/security'
import { loadOfflineFeed, saveOfflineFeed } from '../utils/offlineCache'
import type { FeedMeta } from '../services/api'

/** Put the feed metadata where the shell can read it for the health line. */
function publishMeta(meta: FeedMeta | null) {
  try {
    if (meta) localStorage.setItem('uplift_feed_meta', JSON.stringify(meta))
    else localStorage.removeItem('uplift_feed_meta')
  } catch { /* quota, ignore */ }
  window.dispatchEvent(new Event('uplift:feed-meta'))
}

interface FeedPageProps {
    positivityFilter: number
    onPositivityFilterChange: (v: number) => void
    selectedCategories: string[]
    onCategoriesChange: (c: string[]) => void
    bookmarks: string[]
    onToggleBookmark: (id: string) => void
    lang: Language
    searchQuery?: string
    onSearchClear?: () => void
}

export default function FeedPage({
    positivityFilter,
    onPositivityFilterChange,
    selectedCategories,
    onCategoriesChange,
    bookmarks,
    onToggleBookmark,
    lang,
    searchQuery = '',
    onSearchClear,
}: FeedPageProps) {
    const [allFeed, setAllFeed] = useState<FeedItem[]>([])
    const [loading, setLoading] = useState(true)
    const [refreshing, setRefreshing] = useState(false)
    const [visible, setVisible] = useState(20)
    const [autoRefresh, setAutoRefresh] = useState(true)
    const [intro, setIntro] = useState<string>('')
    const [deepDiveItem, setDeepDiveItem] = useState<FeedItem | null>(null)
    const [deepDiveExplanation, setDeepDiveExplanation] = useState<string>('')
    const [deepDiveLoading, setDeepDiveLoading] = useState(false)
    const [lightboxImage, setLightboxImage] = useState<string | null>(null)
    const [offlineSince, setOfflineSince] = useState<string | null>(null)
    const [meta, setMeta] = useState<FeedMeta | null>(null)
    const intervalRef = useRef<number | null>(null)

    const load = useCallback(async (refresh = false) => {
        if (refresh) {
            setRefreshing(true)
            try {
                const { items, meta: feedMeta } = await fetchFeed(lang, {
                    minScore: positivityFilter,
                    categories: selectedCategories,
                    search: searchQuery,
                })
                setAllFeed(items)
                setMeta(feedMeta)
                saveOfflineFeed(items)
                setOfflineSince(null)
                publishMeta(feedMeta)
            } catch {
                // Offline: show the stored stories and say so.
                const cached = loadOfflineFeed()
                if (cached) {
                    setAllFeed(cached.items)
                    setOfflineSince(cached.savedAt)
                }
            } finally {
                setRefreshing(false)
            }
        } else {
            setLoading(true)
            try {
                const { items, meta: feedMeta } = await fetchFeed(lang, {
                    minScore: positivityFilter,
                    categories: selectedCategories,
                    search: searchQuery,
                })
                setAllFeed(items)
                setMeta(feedMeta)
                saveOfflineFeed(items)
                setOfflineSince(null)
                publishMeta(feedMeta)
                setVisible(20)
                try {
                    const digest = await fetchDailyDigest(lang)
                    if (digest.intro) setIntro(digest.intro)
                } catch {
                    // The digest is decoration, never a reason to blank the feed.
                }
            } catch {
                // Offline or a failing worker: fall back to the stored stories.
                const cached = loadOfflineFeed()
                if (cached) {
                    setAllFeed(cached.items)
                    setOfflineSince(cached.savedAt)
                }
            } finally {
                setLoading(false)
            }
        }
    }, [lang, positivityFilter, selectedCategories, searchQuery])

    useEffect(() => {
        if (autoRefresh) {
            intervalRef.current = setInterval(() => load(true), 60000) // Auto-refresh every 60 seconds
        } else {
            if (intervalRef.current) {
                clearInterval(intervalRef.current)
                intervalRef.current = null
            }
        }
        return () => {
            if (intervalRef.current) clearInterval(intervalRef.current)
        }
    }, [autoRefresh, load])

    useEffect(() => { load() }, [load])

    const filtered = allFeed.filter(item => {
        const passesScore = item.positivityScore >= positivityFilter / 10
        const passesCategory = selectedCategories.length === 0 || selectedCategories.includes(item.category)
        const passesSearch = searchQuery === '' ||
            item.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
            item.content.toLowerCase().includes(searchQuery.toLowerCase()) ||
            item.sourceName.toLowerCase().includes(searchQuery.toLowerCase())
        return passesScore && passesCategory && passesSearch
    })

    const shown = filtered.slice(0, visible)
    const hasMore = visible < filtered.length

    // Why the feed is empty matters more than the fact that it is empty. Name
    // the gate that removed every story, and offer the one change that opens it.
    const gates = [
        {
            id: 'score',
            active: positivityFilter > 0,
            hidden: allFeed.filter(i => i.positivityScore < positivityFilter / 10).length,
            relax: () => onPositivityFilterChange(Math.max(0, positivityFilter - 25)),
            label: lang === 'sw' ? 'Kipimo cha furaha' : 'The positivity filter',
            hint: lang === 'sw'
                ? `Inazuia hadithi chini ya ${positivityFilter}%.`
                : `Hides stories below ${positivityFilter}% positive.`,
        },
        {
            id: 'category',
            active: selectedCategories.length > 0,
            hidden: allFeed.filter(i => !selectedCategories.includes(i.category)).length,
            relax: () => onCategoriesChange([]),
            label: lang === 'sw' ? 'Kategoria' : 'The category filter',
            hint: lang === 'sw'
                ? `Unaweka kategoria kama ${selectedCategories.join(', ')}.`
                : `Only ${selectedCategories.join(', ')} selected.`,
        },
        {
            id: 'search',
            active: searchQuery.trim() !== '',
            hidden: allFeed.length,
            relax: () => onSearchClear?.(),
            label: lang === 'sw' ? 'Utafutaji' : 'The search',
            hint: lang === 'sw'
                ? `Hakuna mambo yanayolingana na "${searchQuery}".`
                : `Nothing matches "${searchQuery}".`,
        },
    ]
    const blocking = gates.filter(g => g.active && g.hidden > 0)

    const handleDeepDive = async (item: FeedItem) => {
        setDeepDiveItem(item)
        setDeepDiveExplanation('')
        setDeepDiveLoading(true)
        try {
            const explanation = await fetchAIDeepDive(
                item.title,
                item.classification || item.category || 'uplifting story',
                lang
            )
            setDeepDiveExplanation(explanation)
        } catch {
            setDeepDiveExplanation(lang === 'sw' ? 'Samahani, siwezi kutoa maelezo sasa.' : 'Sorry, I could not generate an explanation right now.')
        } finally {
            setDeepDiveLoading(false)
        }
    }

    return (
        <div>
            {/* X-style Feed Header */}
            <div className="x-feed-header">
                <div className="x-feed-title">
                    <h1>{lang === 'sw' ? 'Nyumbani' : 'Home'}</h1>
                </div>
                <div className="x-feed-stats">
                    {loading ? (
                        <span className="x-loading">Loading...</span>
                    ) : (
                        <span>{filtered.length} stories</span>
                    )}
                    <button
                        id="refresh-feed"
                        className="x-refresh-btn"
                        onClick={() => load(true)}
                        disabled={refreshing}
                        title={refreshing ? 'Refreshing...' : 'Refresh'}
                    >
                        <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
                    </button>
                </div>
            </div>

            {/* Latest news ticker (Newspaper X style) */}
            {allFeed.length > 0 && (
              <div className="news-ticker">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--brand-x)] mr-3">Latest</span>
                <span className="news-ticker-inner">
                  {allFeed.slice(0, 8).map((it, i) => (
                    <a key={it.id} href={it.sourceUrl} target="_blank" rel="noopener noreferrer" className="mr-8 text-[13px] text-[var(--text-secondary)] hover:text-[var(--brand-x)]">
                      {sanitizeHtml(it.title, 60)}{i < 7 ? '  •  ' : ''}
                    </a>
                  ))}
                  {allFeed.slice(0, 8).map((it, i) => (
                    <a key={it.id + '-dup'} href={it.sourceUrl} target="_blank" rel="noopener noreferrer" className="mr-8 text-[13px] text-[var(--text-secondary)] hover:text-[var(--brand-x)]">
                      {sanitizeHtml(it.title, 60)}{i < 7 ? '  •  ' : ''}
                    </a>
                  ))}
                </span>
              </div>
            )}

            {/* Offline banner */}
            {offlineSince && (
                <div className="offline-banner">
                    <WifiOff size={13} />
                    <span>
                        {lang === 'sw'
                            ? `Nje ya mtandao. Hadithi zilizohifadhiwa hadi ${offlineSince.slice(0, 10)}.`
                            : `Offline. Showing stories stored on ${offlineSince.slice(0, 10)}.`}
                    </span>
                </div>
            )}

            {/* Feed health: which sources answered, and how fresh */}
            {meta && !offlineSince && (
                <div className="health-line">
                    <span className={`health-dot${(meta.freshnessMinutes ?? 0) > 30 ? ' is-warn' : ''}`} />
                    <span>
                        {Object.entries(meta.bySource).map(([src, n]) => `${src} ${n}`).join(' · ') || 'no sources'}
                        {' · '}
                        {lang === 'sw'
                            ? `${meta.total} hadithi`
                            : `${meta.total} stories from ${Object.keys(meta.bySource).length} sources`}
                        {meta.freshnessMinutes != null && (
                            lang === 'sw'
                                ? ` · imesasisha dakika ${meta.freshnessMinutes}`
                                : ` · refreshed ${meta.freshnessMinutes} min ago`
                        )}
                    </span>
                </div>
            )}

            {/* Intro banner */}
            {intro && (
                <div className="px-4 py-3 border-b border-[var(--border)]" style={{ background: 'color-mix(in srgb, var(--brand-x) 8%, transparent)' }}>
                    <p className="x-feed-intro">
                        <Sparkles size={12} className="text-[var(--brand-x)]" />
                        {intro.length > 120 ? intro.substring(0, 120) + '...' : intro}
                    </p>
                </div>
            )}

            {/* Compact filters */}
            <div className="x-filters">
                <CategoryFilter selected={selectedCategories} onChange={onCategoriesChange} />
                <div className="x-filter-right">
                    <PositivitySlider
                    value={positivityFilter}
                    onChange={onPositivityFilterChange}
                    passingCount={allFeed.filter(i => i.positivityScore >= positivityFilter / 10).length}
                    totalCount={allFeed.length}
                  />
                    <button
                        className={`x-auto-btn ${autoRefresh ? 'active' : ''}`}
                        onClick={() => setAutoRefresh(!autoRefresh)}
                    >
                        {autoRefresh ? 'Auto' : 'Manual'}
                    </button>
                </div>
            </div>

            {/* Feed */}
            {loading ? (
                <div>
                    {[1, 2, 3, 4, 5].map(i => <FeedCardSkeleton key={i} />)}
                </div>
            ) : filtered.length === 0 ? (
                <div className="x-empty">
                    <Heart size={40} style={{ color: 'var(--text-muted)' }} />
                    <p>{lang === 'sw' ? 'Hakuna hadithi inayoonyesha' : 'No stories match'}</p>
                    {blocking.length > 0 ? (
                        <>
                            <p>
                                {lang === 'sw'
                                    ? `Hadithi ${blocking.reduce((n, g) => n + g.hidden, 0)} zilihinjika.`
                                    : `${blocking.reduce((n, g) => n + g.hidden, 0)} stories are being held back.`}
                            </p>
                            <div className="gate-list">
                                {blocking.map(g => (
                                    <div className="gate-row" key={g.id}>
                                        <div>
                                            <strong>{g.label}</strong>
                                            <span>{g.hint}</span>
                                        </div>
                                        <button className="btn btn-outline" onClick={g.relax}>
                                            {lang === 'sw' ? 'Weka sawa' : 'Relax this'}
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </>
                    ) : (
                        <p>
                            {lang === 'sw'
                                ? 'Chanzo kimeisha kurusha. Jaribu upya.'
                                : 'The feeds have nothing to show yet. Try refreshing.'}
                        </p>
                    )}
                    <button
                        className="btn btn-primary"
                        style={{ padding: '10px 20px', fontSize: '14px' }}
                        onClick={() => { onPositivityFilterChange(70); onCategoriesChange([]); onSearchClear?.() }}
                    >
                        {lang === 'sw' ? 'Anza upya' : 'Reset filters'}
                    </button>
                </div>
            ) : (
                <>
                    <div className="magazine-grid">
                        {shown.map((item, idx) => (
                            <FeedCard
                                key={item.id}
                                item={item}
                                index={idx}
                                featured={idx === 0}
                                isBookmarked={bookmarks.includes(item.id)}
                                onBookmark={() => onToggleBookmark(item.id)}
                                onDeepDive={handleDeepDive}
                                onImageClick={setLightboxImage}
                                lang={lang}
                            />
                        ))}
                    </div>

                    {hasMore && (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="x-load-more"
                        >
                            <button
                                id="load-more-btn"
                                className="x-load-more-btn"
                                onClick={() => setVisible(v => v + 20)}
                            >
                                Show more
                            </button>
                        </motion.div>
                    )}
                </>
            )}

            {/* Refreshing indicator */}
            {refreshing && (
                <div className="x-refreshing">
                    <Loader2 size={14} className="spin" />
                    <span>Updating...</span>
                </div>
            )}

            {/* AI Deep Dive Modal */}
            <AnimatePresence>
                {deepDiveItem && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="x-modal-overlay"
                        onClick={() => setDeepDiveItem(null)}
                    >
                        <motion.div
                            initial={{ scale: 0.95, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.95, opacity: 0 }}
                            className="x-modal"
                            onClick={e => e.stopPropagation()}
                        >
                            <div className="x-modal-header">
                                <div className="x-modal-title">
                                    <Sparkles size={18} style={{ color: 'var(--brand-x)' }} />
                                    <span>{lang === 'sw' ? 'Kwa Nini?' : 'Why This Might Interest You'}</span>
                                </div>
                                <button onClick={() => setDeepDiveItem(null)} className="x-close-btn">
                                    <X size={18} />
                                </button>
                            </div>
                            
                            <h4 className="x-modal-story-title">{deepDiveItem.title}</h4>
                            
                            {deepDiveLoading ? (
                                <div className="x-modal-loading">
                                    <Loader2 size={16} className="spin" />
                                    <span>{lang === 'sw' ? 'Inazalisha...' : 'Generating...'}</span>
                                </div>
                            ) : (
                                <p className="x-modal-content">{deepDiveExplanation}</p>
                            )}
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Image Lightbox */}
            {lightboxImage && (
                <ImageLightbox
                    src={lightboxImage}
                    alt="Image preview"
                    onClose={() => setLightboxImage(null)}
                />
            )}
        </div>
    )
}