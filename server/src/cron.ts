import type { Env } from './types'
import { syncCirclePosts, updateReciprocityScores } from './services/circle'
import { refreshFeedCache } from './routes/feed'

export async function scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
  // Run every 15 minutes to fetch X lists and sync posts
  ctx.waitUntil(syncCirclePosts(env))

  // Warm the feed cache from here, and alternate the batch so both halves of
  // the source pack land in the same feed over consecutive runs.
  // ROTATE: one group of sources per tick, so every tick finishes inside the
  // scheduled CPU budget. The rotation counter lives in KV.
  ctx.waitUntil((async () => {
    try {
      const stored = Number(await env.UPLIFT_CACHE.get('feed:rotation') || 0)
      const rotation = Number.isFinite(stored) ? stored : 0
      await env.UPLIFT_CACHE.put('feed:rotation', String((rotation + 1) % 4))
      await refreshFeedCache(env, undefined, 0, rotation)
    } catch (e) {
      console.error('cron feed refresh failed', e)
    }
  })())
  
  // If it's a weekly cron trigger, update reciprocity
  if (event.cron === "0 0 * * 0") { // Every Sunday midnight
    ctx.waitUntil(updateReciprocityScores(env))
  }
}
