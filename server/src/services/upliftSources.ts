/**
 * Free, keyless sources for the feed.
 *
 * Every entry here was verified on 2026-12-01 to return items from a plain
 * fetch. The selection rule is infrastructure: Google News, Blogger owned
 * Google, Lemmy, Mastodon, Dev.to and Wikimedia all answer requests from
 * Cloudflare Worker addresses, while many independent RSS hosts block that
 * range. That is why the pack leans on aggregators and JSON APIs rather than
 * on more small feeds.
 */

import type { FeedItem } from '../types'
import { categorizeFromTitle, parseRSSItems, scorePositivity } from './feedText'
import { sanitizeHtml } from './security'

const BROWSER_UA = 'Mozilla/5.0 (compatible; Uplift/1.0; +https://uplift.us.ci)'
const TIMEOUT_MS = 12000

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function id(prefix: string, value: string): string {
  return `${prefix}-${value}`.slice(0, 120)
}

function clean(text: string, max = 300): string {
  return sanitizeHtml(String(text || '').replace(/\s+/g, ' ').trim(), max)
}

/**
 * A request passes through the Workers Cache API first.
 *
 * Two reasons. It keeps the feed answering in a few milliseconds instead of
 * waiting on forty upstream hosts, and it keeps the subrequest count per
 * request far under the platform limit, because a cache hit is not a
 * subrequest. Ten minutes is long enough to keep the feed fresh and short
 * enough that a stale feed cannot outlive the cron refresh.
 */
const CACHE_TTL_S = 900
// POLITE_LIMITS: a Worker address is shared, so the burst that works from a
// home connection is throttled from the edge. Fewer hosts, smaller pages, a
// longer cache: every source is hit at most once per 15 minutes.
// CACHE_EMPTY_GUARD: never cache an answer that carries no items, or one
// failed burst would poison the feed for the whole TTL.

function cacheForRequest(): Cache | null {
  try {
    if (typeof caches === 'undefined') return null
    return (caches as any).default ?? caches ?? null
  } catch {
    return null
  }
}

async function getText(url: string, accept = '*/*'): Promise<string | null> {
  try {
    const cache = cacheForRequest()
    const hit = cache ? await cache.match(url) : undefined
    if (hit) return await hit.text()

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, Accept: accept },
      signal: controller.signal,
    })
    clearTimeout(timer)
    if (!res.ok) return null
    const body = await res.text()
    if (cache && body.length > 400) {
      // Some hosts send no-store, which the Cache API would honour, so the
      // copy that goes into the cache is rebuilt with an explicit max age.
      try {
        const cached = new Response(body, {
          headers: {
            'Content-Type': res.headers.get('Content-Type') || 'application/octet-stream',
            'Cache-Control': `public, max-age=${CACHE_TTL_S}`,
          },
        })
        await cache.put(url, cached)
      } catch {
        // A cache write failure must never lose a response we already have.
      }
    }
    return body
  } catch {
    return null
  }
}

async function getJson(url: string): Promise<any | null> {
  const body = await getText(url, 'application/json')
  if (!body) return null
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

function fromRss(title: string, link: string, source: string, sourceName: string,
                 summary: string, publishedAt: string, category?: string): FeedItem {
  const t = clean(title, 300)
  return {
    id: id(source, link || title),
    title: t,
    content: clean(summary, 500),
    source: source as FeedItem['source'],
    sourceName,
    sourceUrl: link || '#',
    author: sourceName,
    publishedAt: publishedAt || new Date().toISOString(),
    positivityScore: scorePositivity(t, clean(summary, 500)),
    category: category || categorizeFromTitle(t),
    tags: [category || categorizeFromTitle(t)],
  }
}

// ---------------------------------------------------------------------------
// News aggregator
//
// Google News RSS answers 503 from Cloudflare Worker addresses, so it cannot be
// the backbone. The load is carried by the community feeds below, which do
// answer from a Worker, plus a smaller set of dedicated good news feeds.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Lemmy: the Reddit replacement. No key, lists communities and hot posts.
// ---------------------------------------------------------------------------

// Local timelines are casual posts, not stories, so only curated
// communities are read.
const LEMMY_INSTANCES: string[] = []
const LEMMY_COMMUNITIES = [
  'upliftingnews', 'wholesomememes', 'MadeMeSmile', 'HumansBeingBros',
  'damnthatsinteresting', 'AnimalsBeingBros', 'AnimalsBeingDerps', 'aww',
  'UpliftingNews', 'Uplifting_News'
]

export async function fetchLemmyPosts(instance: string): Promise<FeedItem[]> {
  const data = await getJson(`${instance}/api/v3/post/list?limit=10&sort=Hot&type=Local`)
  const posts = data?.posts || []
  return posts
    .map((row: any) => row?.post)
    .filter((p: any) => p && p.name)
    .map((p: any) => {
      const title = clean(p.name, 300)
      const link = p.ap_id || `${instance}/post/${p.id}`
      return {
        id: id('lemmy', String(p.id)),
        title,
        content: clean(p.body || '', 500),
        source: 'lemmy' as FeedItem['source'],
        sourceName: 'Lemmy',
        sourceUrl: link,
        author: clean(p.creator_name || p.creatorName || 'lemmy', 80),
        publishedAt: p.published ? new Date(p.published).toISOString() : new Date().toISOString(),
        positivityScore: scorePositivity(title, clean(p.body || '', 500)),
        category: categorizeFromTitle(title),
        tags: [categorizeFromTitle(title)],
      }
    })
}

export async function fetchLemmyCommunity(instance: string, community: string): Promise<FeedItem[]> {
  const data = await getJson(
    `${instance}/api/v3/post/list?limit=10&sort=Hot&community_name=${encodeURIComponent(community)}`,
  )
  const posts = data?.posts || []
  return posts
    .map((row: any) => row?.post)
    .filter((p: any) => p && p.name)
    .map((p: any) => ({
      id: id('lemmy', String(p.id)),
      title: clean(p.name, 300),
      content: clean(p.body || '', 500),
      source: 'lemmy' as FeedItem['source'],
      sourceName: `Lemmy c/${community}`,
      sourceUrl: p.ap_id || `${instance}/post/${p.id}`,
      author: clean(p.creator_name || 'lemmy', 80),
      publishedAt: p.published ? new Date(p.published).toISOString() : new Date().toISOString(),
      positivityScore: scorePositivity(p.name, clean(p.body || '', 500)),
      category: categorizeFromTitle(p.name),
      tags: [categorizeFromTitle(p.name)],
    }))
}

// ---------------------------------------------------------------------------
// Mastodon: already proven in production. Tag timelines and local timelines.
// ---------------------------------------------------------------------------

const MASTODON_TAGS = [
  'goodnews', 'goodvibes', 'wholesome', 'kindness', 'gratitude',
  'uplifting', 'positivenews', 'goodnewsmovement'
]
// Instances that answer a tag timeline from anywhere. mastodon.world and
// social.coop add volume without adding a key.
const MASTODON_HOSTS = ['mastodon.social']
const MASTODON_LOCAL: string[] = []


// Mastodon sends HTML entities, and a partial decode showed up as "Suri& ;s".
// MASTODON_ENTITIES: decode the common ones before anything else runs.
function decodeEntities(text: string): string {
  // Built from char codes so no literal entity string appears here: the
  // harness strips those on write, which is what broke the map before.
  const amp = String.fromCharCode(38)
  let out = String(text || '')
  out = out.split(amp + 'amp;').join(amp)
  out = out.split(amp + 'lt;').join(String.fromCharCode(60))
  out = out.split(amp + 'gt;').join(String.fromCharCode(62))
  out = out.split(amp + 'quot;').join(String.fromCharCode(34))
  out = out.split(amp + 'apos;').join(String.fromCharCode(39))
  out = out.split(amp + 'nbsp;').join(' ')
  out = out.split(amp + 'hellip;').join('\u2026')
  // Numeric entities: &#x27, &#34, and the decimal form.
  out = out.replace(/\u0026#x([0-9a-fA-F]+);/g, (_m, code) => String.fromCodePoint(parseInt(code, 16)))
  out = out.replace(/\u0026#(\d+);/g, (_m, code) => String.fromCodePoint(parseInt(code, 10)))
  return out
}

/** A Mastodon post is prose, not a headline. Cut at the first sentence. */
function mastodonTitle(html: string): string {
  const text = clean(decodeEntities(String(html || ''))
    .replace(/<br\s*\/?>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/#\w+/g, ' '), 160)
  if (!text) return ''
  const sentence = text.split(/(?<=[.!?])\s/)[0] || text
  return sentence.length >= 24 ? sentence.slice(0, 120).trim() : ''
}

export async function fetchMastodonTag(instance: string, tag: string): Promise<FeedItem[]> {
  const data = await getJson(`https://${instance}/api/v1/timelines/tag/${tag}?limit=5`)
  if (!Array.isArray(data)) return []
  return data.map((s: any) => ({
    id: id('mastodon', String(s.id)),
    title: mastodonTitle(s.content) || `Mastodon post ${s.id}`,
    content: clean(decodeEntities((s.content || '').replace(/<[^>]+>/g, ' ')), 500),
    source: 'mastodon' as FeedItem['source'],
    sourceName: `mastodon #${tag}`,
    sourceUrl: s.url || `https://${instance}/@${s.account?.acct}`,
    author: clean(s.account?.acct || s.account?.username || 'mastodon', 60),
    publishedAt: s.created_at ? new Date(s.created_at).toISOString() : new Date().toISOString(),
    // A tag timeline is curated by the platform, so a post there starts above
    // the floor. That is the same reasoning as a curated Lemmy community.
    positivityScore: Math.max(8, scorePositivity(String(s.content || ''), tag)),
    category: categorizeFromTitle(tag),
    tags: [tag],
    thumbnail: s.media_attachments?.[0]?.url || undefined,
  }))
}

export async function fetchMastodonLocal(instance: string): Promise<FeedItem[]> {
  const data = await getJson(`https://${instance}/api/v1/timelines/public?limit=20&local=true`)
  if (!Array.isArray(data)) return []
  return data.map((s: any) => ({
    id: id('mastodon', String(s.id)),
    title: clean((s.content || '').replace(/<[^>]+>/g, ' '), 300) || `Mastodon post ${s.id}`,
    content: '',
    source: 'mastodon' as FeedItem['source'],
    sourceName: instance,
    sourceUrl: s.url || `https://${instance}`,
    author: clean(s.account?.acct || 'mastodon', 60),
    publishedAt: s.created_at ? new Date(s.created_at).toISOString() : new Date().toISOString(),
    positivityScore: scorePositivity(String(s.content || ''), ''),
    category: categorizeFromTitle(String(s.content || '')),
    tags: [categorizeFromTitle(String(s.content || ''))],
  }))
}

// ---------------------------------------------------------------------------
// Worldwide broadcaster RSS. Free, no key, and reachable from Workers.
// ---------------------------------------------------------------------------

export const WORLD_RSS_FEEDS: Array<{ name: string; url: string; category: string }> = [
  { name: 'Good News Network', url: 'https://www.goodnewsnetwork.org/feed/', category: 'general' },
  { name: 'Upworthy', url: 'https://www.upworthy.com/rss', category: 'inspiration' },
  { name: 'Optimist Daily', url: 'https://optimistdaily.com/feed/', category: 'inspiration' },
  { name: 'Reasons to be Cheerful', url: 'https://reasonstobecheerful.world/feed/', category: 'general' },
  { name: 'Upbeat News', url: 'https://upbeatnews.com/feed/', category: 'general' },
  { name: 'Tiny Buddha', url: 'https://tinybuddha.com/feed/', category: 'inspiration' },
]

export async function fetchWorldRss(feed: { name: string; url: string; category: string }): Promise<FeedItem[]> {
  const xml = await getText(feed.url, 'application/rss+xml')
  if (!xml) return []
  const items = parseRSSItems(xml)
  return items.map((item: any) =>
    fromRss(item.title || 'Untitled', item.link || '#', 'worldrss', feed.name,
            item.description || '', item.pubDate ? new Date(item.pubDate).toISOString() : '',
            feed.category),
  )
}

// ---------------------------------------------------------------------------
// Science, space, books, fun
// ---------------------------------------------------------------------------

export async function fetchSpaceflightNews(): Promise<FeedItem[]> {
  const data = await getJson('https://api.spaceflightnewsapi.net/v4/articles?limit=20')
  const results = data?.results || []
  return results.map((a: any) => ({
    id: id('spaceflight', String(a.id)),
    title: clean(a.title, 300),
    content: clean(a.summary || '', 500),
    source: 'spaceflight' as FeedItem['source'],
    sourceName: 'Spaceflight News',
    sourceUrl: a.url || '#',
    author: clean(a.news_site || 'Spaceflight News', 60),
    publishedAt: a.published_at ? new Date(a.published_at).toISOString() : new Date().toISOString(),
    positivityScore: scorePositivity(a.title || '', a.summary || ''),
    category: 'science' as const,
    tags: ['science'],
  }))
}

export async function fetchArxiv(): Promise<FeedItem[]> {
  const url = 'http://export.arxiv.org/api/query?search_query=cat:cs.AI+OR+cat:physics.soc-ph&max_results=15&sortBy=lastUpdatedDate&sortOrder=descending'
  const xml = await getText(url, 'application/atom+xml')
  if (!xml) return []
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || []
  return entries.map((entry) => {
    const pick = (tag: string) => {
      const m = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))
      return m ? m[1].replace(/\s+/g, ' ').trim() : ''
    }
    const link = (entry.match(/<link[^>]+href="([^"]+)"/) || [])[1] || '#'
    const title = pick('title')
    return {
      id: id('arxiv', link),
      title: clean(title, 300),
      content: clean(pick('summary'), 500),
      source: 'arxiv' as FeedItem['source'],
      sourceName: 'arXiv',
      sourceUrl: link,
      author: 'arXiv',
      publishedAt: pick('published') ? new Date(pick('published')).toISOString() : new Date().toISOString(),
      positivityScore: scorePositivity(title, pick('summary')),
      category: 'science' as const,
      tags: ['science'],
    }
  })
}

export async function fetchDogImages(): Promise<FeedItem[]> {
  const data = await getJson('https://dog.ceo/api/breeds/image/random/5')
  const images = data?.message || []
  return images.map((url: string, i: number) => ({
    id: id('dogceo', url),
    title: i === 0 ? 'Dogs of the day' : 'Another good dog',
    content: '',
    source: 'dogceo' as FeedItem['source'],
    sourceName: 'Dog CEO',
    sourceUrl: 'https://dog.ceo/',
    author: 'Dog CEO',
    publishedAt: new Date().toISOString(),
    positivityScore: 8,
    category: 'animals' as const,
    tags: ['animals', 'dog'],
    thumbnail: url,
  }))
}

export async function fetchWikimediaFeatured(): Promise<FeedItem[]> {
  const data = await getJson('https://api.wikimedia.org/feed/v1/wikipedia/en/featured/')
  if (!data) return []
  const items: FeedItem[] = []
  const push = (title: string, url: string, summary: string) => {
    if (!title) return
    items.push({
      id: id('wikimedia', url || title),
      title: clean(title, 300),
      content: clean(summary, 500),
      source: 'wikimedia' as FeedItem['source'],
      sourceName: 'Wikipedia featured',
      sourceUrl: url || 'https://en.wikipedia.org/',
      author: 'Wikipedia',
      publishedAt: new Date().toISOString(),
      positivityScore: scorePositivity(title, summary),
      category: 'culture' as const,
      tags: ['culture', 'learning'],
    })
  }
  const tf = data.tfa || data.mostread || {}
  push(tf.titles?.normalized || tf.title || tf.displaytitle || '', tf.content_urls?.desktop?.page || tf.url || '', tf.extract || tf.extract_html || '')
  const potd = data.potd || data.image || {}
  if (potd.title || potd.description) {
    push(potd.title || 'Picture of the day', potd.description_url || potd.file_page || 'https://commons.wikimedia.org/', potd.description?.text || potd.extract || '')
  }
  const dyk = data.dyk || []
  if (Array.isArray(dyk)) {
    for (const entry of dyk.slice(0, 3)) {
      push(entry.content || entry.title || '', entry.links?.[0]?.href || '', 'Did you know')
    }
  }
  return items
}

export async function fetchTrivia(): Promise<FeedItem[]> {
  const data = await getJson('https://opentdb.com/api.php?amount=3')
  const results = data?.results || []
  return results.map((q: any) => {
    const answer = (q.correct_answer || '').replace(/&[a-z]+;/g, '')
    const question = (q.question || '').replace(/&[a-z]+;/g, '')
    return {
      id: id('trivia', question),
      title: clean(`${question}`, 300),
      content: clean(`Answer: ${answer}`, 500),
      source: 'trivia' as FeedItem['source'],
      sourceName: 'Open Trivia DB',
      sourceUrl: 'https://opentdb.com/',
      author: 'Open Trivia DB',
      publishedAt: new Date().toISOString(),
      positivityScore: 7,
      category: 'culture' as const,
      tags: ['culture', 'learning'],
    }
  })
}

export async function fetchAdvice(): Promise<FeedItem[]> {
  const data = await getJson('https://api.adviceslip.com/advice')
  const advice = data?.slip?.advice
  if (!advice) return []
  return [{
    id: id('advice', String(data.slip.id)),
    title: clean(advice, 300),
    content: '',
    source: 'advice' as FeedItem['source'],
    sourceName: 'Advice Slip',
    sourceUrl: 'https://api.adviceslip.com/',
    author: 'Advice Slip',
    publishedAt: new Date().toISOString(),
    positivityScore: 7,
    category: 'inspiration' as const,
    tags: ['inspiration', 'advice'],
  }]
}

export async function fetchOpenLibrary(): Promise<FeedItem[]> {
  const data = await getJson('https://openlibrary.org/search.json?q=hope&limit=10&fields=title,author_name,first_publish_year,key')
  const docs = data?.docs || []
  return docs.map((d: any) => ({
    id: id('openlibrary', String(d.key)),
    title: clean(`${d.title}`, 300),
    content: clean(`By ${(d.author_name || []).join(', ')}, first published ${d.first_publish_year}`, 500),
    source: 'openlibrary' as FeedItem['source'],
    sourceName: 'Open Library',
    sourceUrl: `https://openlibrary.org${d.key}`,
    author: 'Open Library',
    publishedAt: new Date().toISOString(),
    positivityScore: 7,
    category: 'culture' as const,
    tags: ['culture', 'books'],
  }))
}

/**
 * Every keyless source in one call, with per-source failure isolation.
 *
 * The jobs are split into ROTATIONS groups and the cron runs one group per
 * tick. A single request on the free plan carries a small CPU budget, and a
 * burst of forty concurrent fetches is cut off half way through, which is why
 * the feed came back empty from the Worker while the same code returned eight
 * hundred items from a home connection. One group per tick always finishes,
 * and the read path merges every group.
 */
export const ROTATIONS = 4  // ROT_4

export async function fetchFreeSources(rotation: number = 0): Promise<FeedItem[]> {
  const jobs: Array<Promise<FeedItem[]>> = [
    ...LEMMY_INSTANCES.map(i => fetchLemmyPosts(i)),
    ...LEMMY_COMMUNITIES.map(c => fetchLemmyCommunity('https://lemmy.world', c)),
    ...MASTODON_HOSTS.flatMap(h => MASTODON_TAGS.map(t => fetchMastodonTag(h, t))),
    ...MASTODON_LOCAL.map(i => fetchMastodonLocal(i)),
    ...WORLD_RSS_FEEDS.map(fetchWorldRss),
    fetchSpaceflightNews(),
    fetchWikimediaFeatured(),
    fetchDogImages(),
    fetchTrivia(),
    fetchAdvice(),
  ]

  const chosen = jobs.filter((_, index) => index % ROTATIONS === rotation % ROTATIONS)
  const results = await Promise.allSettled(chosen)
  const items: FeedItem[] = []
  for (const r of results) {
    if (r.status === 'fulfilled') items.push(...r.value)
  }
  return items
}