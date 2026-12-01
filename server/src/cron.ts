import type { Env } from './types'
import { syncCirclePosts, updateReciprocityScores } from './services/circle'
import { refreshFeedCache } from './routes/feed'

export async function scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
  // Run every 15 minutes to fetch X lists and sync posts
  ctx.waitUntil(syncCirclePosts(env))

  // Warm the feed cache from here. The scheduled context carries a larger CPU
  // budget than a user request, so the sources are all fetched even when a
  // page view cannot afford them.
  ctx.waitUntil(refreshFeedCache(env))
  
  // If it's a weekly cron trigger, update reciprocity
  if (event.cron === "0 0 * * 0") { // Every Sunday midnight
    ctx.waitUntil(updateReciprocityScores(env))
  }
}
