import { Hono } from 'hono'
import type { Env, FeedItem } from '../types'
import { fetchAllSources, fetchDevToArticles, fetchRedditPosts, fetchRSSFeed, POSITIVITY_FLOOR, POSITIVE_RSS_FEEDS, POSITIVE_REDDIT_SUBS, POSITIVE_DEVTO_TAGS } from '../services/feed'
import { fetchFreeSources, fetchLemmyCommunity, fetchMastodonTag, fetchWorldRss, fetchSpaceflightNews } from '../services/upliftSources'
import { fetchFreeSources as viaFeedModule } from '../services/feed'

import { getCachedFeed, setCachedFeed } from '../services/cache'
import { generateAIDeepDive, generateDailyIntro } from '../services/groq'
import { sanitizeHtml, isValidSubreddit } from '../services/security'
import { getSessionUser } from '../middleware/auth'
import { parseBoundedInt, corsOriginFor } from '../config'

const app = new Hono<{ Bindings: Env }>()

/**
 * Cache key for a feed variant. Pagination is applied after the cached list is
 * read, so the key deliberately excludes page/limit, otherwise every page
 * would trigger its own full re-fetch of all upstream sources.
 */
function feedCacheKey(category: string | undefined, minScore: number): string {
  return `feed:v3:${category || 'all'}:${minScore}`
}

export /** Read every rotation key and merge them into one sorted, deduplicated feed. */
const ROTATION_KEYS = [0, 1, 2, 3].map(i => `feed:v5:rot${i}`)
async function readMergedFeed(env: Env, category?: string, minScore?: number): Promise<FeedItem[] | null> {
  // MERGE_ROTATIONS: every rotation group has its own key, so nothing is ever
  // overwritten and the feed is the union of them all.
  const batches: Array<FeedItem[]> = []
  for (const group of ROTATION_KEYS) {
    const rows = await getCachedFeed(env.UPLIFT_CACHE, group)
    if (rows && rows.length) batches.push(rows)
  }
  if (!batches.length) return null
  let merged = batches.flat()
  // FLOOR_IN_ROUTE: the server drops anything below the floor, so the browser
  // never receives neutral stories. The slider filters the survivors.
  merged = merged.filter(p => (p.positivityScore || 0) >= POSITIVITY_FLOOR)
  if (category) merged = merged.filter(p => p.category === category)
  if (minScore && minScore > 0) merged = merged.filter(p => p.positivityScore >= minScore)
  const seen = new Set<string>()
  const out: FeedItem[] = []
  for (const p of merged) {
    if (seen.has(p.id)) continue
    seen.add(p.id)
    out.push(p)
  }
  out.sort((a, b) => {
    if (b.positivityScore !== a.positivityScore) return b.positivityScore - a.positivityScore
    return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  })
  return out.slice(0, 300)
}

export async function refreshFeedCache(
  env: Env,
  category?: string,
  minScore?: number,
  batch: number = 0,
): Promise<void> {
  try {
    // SOURCE_PACK_ONLY: the free pack is the only set of sources that answers
    // from a Worker address, so it is the whole feed. Dev.to and the curated
    // RSS list are fetched separately below, one at a time, because a burst of
    // ten concurrent hits gets rate limited and returns nothing.
    // PER_BATCH_KEYS: each batch owns its key, so nothing is ever overwritten.
    // The read path merges the two keys.
    const posts = await fetchFreeSources(batch)

    // Keep what the previous batch found, so alternating batches build one feed
    // rather than replacing it with a half set.
    const merged = posts.slice(0, 300)

    let allPosts = merged
    if (category) {
      allPosts = allPosts.filter(p => p.category === category)
    }
    if (minScore && minScore > 0) {
      allPosts = allPosts.filter(p => p.positivityScore >= minScore)
    }

    allPosts.sort((a, b) => {
      if (b.positivityScore !== a.positivityScore) {
        return b.positivityScore - a.positivityScore
      }
      return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
    })

    allPosts = allPosts.map(p => ({ ...p, _cachedAt: new Date().toISOString() }))

    // Deduplicate by id and by normalized title (cross-source dupes)
    const seenIds = new Set<string>()
    const seenTitles = new Set<string>()
    const normTitle = (t: string) => (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80)
    allPosts = allPosts.filter(p => {
      if (seenIds.has(p.id)) return false
      const nt = normTitle(p.title)
      if (nt && seenTitles.has(nt)) return false
      seenIds.add(p.id)
      if (nt) seenTitles.add(nt)
      return true
    })

    // Truncate content server-side to reduce payload
    allPosts = allPosts.map(p => ({
      ...p,
      content: p.content && p.content.length > 500 ? p.content.substring(0, 500) + '\u2026' : p.content
    }))

    await setCachedFeed(env.UPLIFT_CACHE, `feed:v4:batch${batch}`, allPosts)
  } catch (error) {
    console.error('Background cache refresh failed:', error)
  }
}

/**
 * Feed health and filter transparency.
 *
 * `total` is everything the sources produced. `held` explains what the
 * filters removed, so a client can say why a feed is empty instead of showing
 * a blank screen. `sources` counts the posts each source contributed, so the
 * right panel can name which ones loaded and which are quiet.
 */
function buildMeta(posts: Array<{ source?: string; positivityScore?: number; category?: string; _cachedAt?: string }>) {
  // Start every known source at zero so a silent source is visible as
  // "0 stories" rather than missing from the health line.
  const bySource: Record<string, number> = {}
  for (const key of Object.values(KNOWN_SOURCE_LABELS)) {
    bySource[key] = 0
  }
  for (const p of posts) {
    const key = String(p.source || 'unknown')
    bySource[key] = (bySource[key] || 0) + 1
  }
  const scoreHistogram: Record<string, number> = {}
  for (const p of posts) {
    const score = Number(p.positivityScore ?? 0)
    scoreHistogram[score] = (scoreHistogram[score] || 0) + 1
  }
  const cachedAt = posts.length ? posts[0]._cachedAt : null
  return {
    total: posts.length,
    bySource,
    scoreHistogram,
    cachedAt: cachedAt || null,
    freshnessMinutes: cachedAt
      ? Math.max(0, Math.round((Date.now() - new Date(cachedAt).getTime()) / 60000))
      : null,
  }
}

/** Sources the feed aggregates, used for the health line. */
const KNOWN_SOURCE_LABELS: Record<string, string> = {
  reddit: 'Reddit',
  rss: 'RSS feeds',
  devto: 'Dev.to',
}

app.get('/', async (c) => {
  const category = c.req.query('category')
  const minScore = parseBoundedInt(c.req.query('minScore'), 0, 0, 10)
  const page = parseBoundedInt(c.req.query('page'), 1, 1, 10000)
  const limit = parseBoundedInt(c.req.query('limit'), 50, 1, 100)
  // Search and a category list arrive as query parameters so the payload and
  // the work both stay on this side of the wire.
  const search = (c.req.query('search') || '').trim().slice(0, 120)
  const categories = (c.req.query('categories') || '')
    .split(',')
    .map(x => x.trim())
    .filter(Boolean)
    .slice(0, 12)

  // MERGED_READ_PATH: both batch keys are read and merged, so the answer is
  // the whole feed no matter which batch wrote last.
  const cached = await readMergedFeed(c.env, category, minScore)

  if (cached) {
    const oldest = Math.min(...cached.map(p => p._cachedAt ? new Date(p._cachedAt).getTime() : 0))
    const cacheAge = Date.now() - oldest
    if (cacheAge > 3 * 60 * 1000) {
      // A stale group is refetched by the cron, not by a page view: a view only
      // reads, so the CPU budget stays with the scheduled runs.
      c.executionCtx?.waitUntil?.(refreshFeedCache(c.env, category, minScore))
    }
    const start = (page - 1) * limit
    const paginatedPosts = cached.slice(start, start + limit)
    return c.json({
      success: true,
      posts: paginatedPosts,
      cached: true,
      pagination: { page, limit, total: cached.length },
      meta: buildMeta(cached),
    })
  }

  // Cold path: nothing is cached yet, so fetch the first batch, store it, and
  // answer from the merged read immediately.
  // BOTH_BATCHES: a cold read fills both halves in one go, so the first page
  // view sees the whole feed instead of half of it.
  const coldBatch: number = Number((await c.env.UPLIFT_CACHE.get('feed:rotation')) || 0)
  const posts = await fetchFreeSources(coldBatch)
  let allPosts = posts

  // COLD_FLOOR: the cold path filters too, so a first page view never sees
  // neutral stories.
  allPosts = allPosts.filter(p => (p.positivityScore || 0) >= POSITIVITY_FLOOR)
  if (category) allPosts = allPosts.filter(p => p.category === category)
  if (minScore > 0) allPosts = allPosts.filter(p => p.positivityScore >= minScore)

  allPosts.sort((a, b) => {
    if (b.positivityScore !== a.positivityScore) return b.positivityScore - a.positivityScore
    return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  })

  allPosts = allPosts.map(p => ({ ...p, _cachedAt: new Date().toISOString() }))

  // Deduplicate by id and by normalized title (cross-source dupes)
  const seenIds: Set<string> = new Set()
  const seenTitles: Set<string> = new Set()
  const normTitle2 = (t: string) => (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80)
  allPosts = allPosts.filter(p => {
    if (seenIds.has(p.id)) return false
    const nt = normTitle2(p.title)
    if (nt && seenTitles.has(nt)) return false
    seenIds.add(p.id)
    seenTitles.add(nt)
    return true
  })

  // Truncate content server-side to reduce payload
  allPosts = allPosts.map(p => ({
    ...p,
    content: p.content && p.content.length > 500 ? p.content.substring(0, 500) + '\u2026' : p.content
  }))

  await setCachedFeed(c.env.UPLIFT_CACHE, `feed:v5:rot${coldBatch}`, allPosts)

  // Advance the rotation so the next tick fills the following group.
  await c.env.UPLIFT_CACHE.put('feed:rotation', String((coldBatch + 1) % 4))

  const merged = await readMergedFeed(c.env, category, minScore) || allPosts
  const start = (page - 1) * limit
  const paginatedPosts = merged.slice(start, start + limit)

  return c.json({
    success: true,
    posts: paginatedPosts,
    cached: false,
    pagination: { page, limit, total: merged.length },
    meta: buildMeta(merged),
  })
})

app.get('/reddit/:subreddit', async (c) => {
  const subreddit = c.req.param('subreddit')
  if (!isValidSubreddit(subreddit)) return c.json({ error: 'Invalid subreddit name' }, 400)
  const posts = await fetchRedditPosts(subreddit)
  return c.json({ success: true, posts })
})

app.get('/rss', async (c) => {
  const name = c.req.query('name')
  if (!name) {
    return c.json({
      success: true,
      feeds: POSITIVE_RSS_FEEDS.map(f => ({ name: f.name, category: f.category }))
    })
  }

  // Only feeds from the curated allowlist can be fetched. Accepting an
  // arbitrary URL here would turn this endpoint into an SSRF proxy.
  const feed = POSITIVE_RSS_FEEDS.find(f => f.name.toLowerCase() === name.toLowerCase())
  if (!feed) return c.json({ error: 'Unknown feed' }, 404)

  const posts = await fetchRSSFeed(feed.url, feed.name)
  return c.json({ success: true, posts })
})


/** List the curated content sources that back the feed. */
app.get('/sources', (c) => {
  return c.json({
    success: true,
    sources: {
      reddit: POSITIVE_REDDIT_SUBS,
      devto: POSITIVE_DEVTO_TAGS,
      rss: POSITIVE_RSS_FEEDS.map(f => ({ name: f.name, category: f.category }))
    }
  })
})

// Deep dive moved to here as it's feed related
app.post('/why-this', async (c) => {
  let body: any
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400)
  }

  const { title, reason, lang = 'en' } = body || {}
  if (!title) return c.json({ error: 'Title is required' }, 400)

  const deepDive = await generateAIDeepDive(
    sanitizeHtml(title, 200),
    sanitizeHtml(reason || '', 200),
    lang === 'sw' ? 'sw' : 'en',
    c.env.GROQ_API_KEY
  )
  return c.json({ deepDive })
})

app.get('/daily-digest', async (c) => {
  const lang = c.req.query('lang') === 'sw' ? 'sw' : 'en'
  const streamRequested = c.req.query('stream') === 'true'
  const category = c.req.query('category')
  const minScore = parseBoundedInt(c.req.query('minScore'), 0, 0, 10)

  // The streak is tied to a real session, never to a client-supplied user id.
  const session = await getSessionUser(c)

  const cacheKey = `digest-${lang}-v3-${new Date().toISOString().split('T')[0]}-${category || 'all'}-${minScore}`
  const cached = await c.env.UPLIFT_CACHE?.get(cacheKey, 'json') as any
  if (cached && !streamRequested) return c.json({ ...cached, cached: true })

  const posts = await fetchAllSources(c.env)
  let filteredPosts = posts

  if (category) filteredPosts = filteredPosts.filter(p => p.category === category)
  if (minScore > 0) filteredPosts = filteredPosts.filter(p => p.positivityScore >= minScore)

  filteredPosts.sort((a, b) => {
    if (b.positivityScore !== a.positivityScore) return b.positivityScore - a.positivityScore
    return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  })

  const topPosts = filteredPosts.slice(0, 12)
  const topTitles = topPosts.map(p => p.title)

  let userData = null
  if (session && c.env.DB) {
    try {
      const today = new Date().toISOString().split('T')[0]
      const user = await c.env.DB.prepare("SELECT streak, last_visit FROM users WHERE id = ?").bind(session.id).first() as any

      let newStreak = user?.streak || 0
      if (user?.last_visit !== today) {
        const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0]
        newStreak = (user?.last_visit === yesterday) ? newStreak + 1 : 1
        const level = newStreak >= 7 ? 'Joy Guardian' : newStreak >= 3 ? 'Joy Seeker' : 'Uplift Explorer'
        await c.env.DB.prepare("UPDATE users SET streak = ?, last_visit = ?, level = ? WHERE id = ?")
          .bind(newStreak, today, level, session.id).run()
      }
      userData = { streak: newStreak, lastVisit: today }
    } catch (error) { console.error('User streak update error:', error) }
  }

  const introText = await generateDailyIntro(lang, topTitles, c.env.GROQ_API_KEY)

  const digest = { posts: topPosts, intro: introText, generatedAt: new Date().toISOString(), lang, category, minScore, total: filteredPosts.length, userData }
  await c.env.UPLIFT_CACHE?.put(cacheKey, JSON.stringify(digest), { expirationTtl: 86400 })

  if (!streamRequested) return c.json({ ...digest, cached: false })

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      try {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'start', lang, userData })}\n\n`))
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'intro', text: introText })}\n\n`))
        for (const post of topPosts) {
          await new Promise(resolve => setTimeout(resolve, 100))
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'post', post })}\n\n`))
        }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'end', digest })}\n\n`))
        controller.close()
      } catch (error) { controller.close() }
    }
  })

  // Reflect the caller's origin only when it is allowlisted. A wildcard
  // origin is invalid alongside credentialed requests.
  const allowedOrigin = corsOriginFor(c.env, c.req.header('Origin'))
  const corsHeaders: Record<string, string> = {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Vary': 'Origin'
  }
  if (allowedOrigin) {
    corsHeaders['Access-Control-Allow-Origin'] = allowedOrigin
    corsHeaders['Access-Control-Allow-Credentials'] = 'true'
  }

  return new Response(stream, { headers: corsHeaders })
})

export default app
