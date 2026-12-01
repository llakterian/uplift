import { Hono } from 'hono'
import type { Env, FeedItem } from '../types'
import { fetchAllSources, fetchDevToArticles, fetchRedditPosts, fetchRSSFeed, POSITIVE_RSS_FEEDS, POSITIVE_REDDIT_SUBS, POSITIVE_DEVTO_TAGS } from '../services/feed'
import { fetchFreeSources, fetchLemmyCommunity, fetchMastodonTag, fetchWorldRss, fetchSpaceflightNews } from '../services/upliftSources'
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

export async function refreshFeedCache(
  env: Env,
  category?: string,
  minScore?: number,
  batch: 0 | 1 = 0,
): Promise<void> {
  try {
    const posts = await fetchAllSources(env, batch)

    // Keep what the previous batch found, so alternating batches build one feed
    // rather than replacing it with a half set.
    const previous = (await getCachedFeed(env.UPLIFT_CACHE, feedCacheKey(category, minScore || 0))) || []
    const merged = [...posts, ...previous.filter(p => !posts.some(n => n.id === p.id))].slice(0, 300)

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

    await setCachedFeed(env.UPLIFT_CACHE, feedCacheKey(category, minScore || 0), allPosts)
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

  const cacheKey = feedCacheKey(category, minScore)
  const cached = await getCachedFeed(c.env.UPLIFT_CACHE, cacheKey)

  if (cached) {
    const cacheAge = Date.now() - (cached[0]?._cachedAt ? new Date(cached[0]._cachedAt).getTime() : 0)
    if (cacheAge > 5 * 60 * 1000) {
      // Alternate the batch on each cold read, so a single request grows the
      // feed instead of rewriting it with the same half.
      const nextBatch: 0 | 1 = Number(await c.env.UPLIFT_CACHE.get('feed:batch')) === 0 ? 1 : 0
      await c.env.UPLIFT_CACHE.put('feed:batch', String(nextBatch))
      c.executionCtx?.waitUntil?.(refreshFeedCache(c.env, category, minScore, nextBatch))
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

  const posts = await fetchAllSources(c.env)
  let allPosts = posts

  if (category) allPosts = allPosts.filter(p => p.category === category)
  if (minScore > 0) allPosts = allPosts.filter(p => p.positivityScore >= minScore)

  allPosts.sort((a, b) => {
    if (b.positivityScore !== a.positivityScore) return b.positivityScore - a.positivityScore
    return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  })

  allPosts = allPosts.map(p => ({ ...p, _cachedAt: new Date().toISOString() }))

  // Deduplicate by id and by normalized title (cross-source dupes)
  const seenIds2 = new Set<string>()
  const seenTitles2 = new Set<string>()
  const normTitle2 = (t: string) => (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80)
  allPosts = allPosts.filter(p => {
    if (seenIds2.has(p.id)) return false
    const nt = normTitle2(p.title)
    if (nt && seenTitles2.has(nt)) return false
    seenIds2.add(p.id)
    if (nt) seenTitles2.add(nt)
    return true
  })

  // Truncate content server-side to reduce payload
  allPosts = allPosts.map(p => ({
    ...p,
    content: p.content && p.content.length > 500 ? p.content.substring(0, 500) + '\u2026' : p.content
  }))

  await setCachedFeed(c.env.UPLIFT_CACHE, cacheKey, allPosts)

  const start = (page - 1) * limit
  const paginatedPosts = allPosts.slice(start, start + limit)

  return c.json({
    success: true,
    posts: paginatedPosts,
    cached: false,
    pagination: { page, limit, total: allPosts.length },
    meta: buildMeta(allPosts),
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

app.get('/debug-sources', async (c) => {
  const env = c.env

  const out: Record<string, unknown> = {}
  const t0 = Date.now()
  const jobs: Array<[string, Promise<FeedItem[]>]> = [
    ['lemmy-upliftingnews', fetchLemmyCommunity('https://lemmy.world', 'upliftingnews')],
    ['mastodon-goodnews', fetchMastodonTag('mastodon.social', 'goodnews')],
    ['worldrss-gnn', fetchWorldRss({ name: 'Good News Network', url: 'https://www.goodnewsnetwork.org/feed/', category: 'general' })],
    ['spaceflight', fetchSpaceflightNews()],
  ]
  for (const [name, p] of jobs) {
    try {
      out[name] = (await p).length
    } catch (e) {
      out[name] = `ERR ${String(e).slice(0, 120)}`
    }
  }
  try {
    const all = await fetchFreeSources(0)
    out['batch0'] = all.length
    const floorPass = all.filter(i => i.positivityScore >= 7).length
    out['floor7'] = floorPass
    out['scores'] = all.slice(0, 12).map(i => `${i.positivityScore}:${i.sourceName}`)
  } catch (e) {
    out['batch0'] = `ERR ${String(e).slice(0, 200)}`
  }
  try {
    const devto = (await Promise.allSettled(POSITIVE_DEVTO_TAGS.map(t => fetchDevToArticles(t))))
      .flatMap(r => r.status === 'fulfilled' ? r.value : [])
    const rss = (await Promise.allSettled(POSITIVE_RSS_FEEDS.slice(0, 10).map(f => fetchRSSFeed(f.url, f.name))))
      .flatMap(r => r.status === 'fulfilled' ? r.value : [])
    const all2 = await fetchAllSources(env, 0)
    out['devto'] = devto.length
    out['rss'] = rss.length
    out['allSources'] = all2.length
    out['devtoSample'] = devto.slice(0, 2).map(i => i.sourceName)
    out['rssSample'] = rss.slice(0, 2).map(i => i.sourceName)
  } catch (e) {
    out['allSources'] = `ERR ${String(e).slice(0, 300)}`
  }
  out['ms'] = Date.now() - t0
  return c.json(out)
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
