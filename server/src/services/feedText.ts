// Text helpers shared by every source module. This module imports nothing
// from the other services, so the source modules never form a cycle.

import { sanitizeHtml } from './security'



export function decodeHTMLEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&mdash;/g, ', ')
    .replace(/&ndash;/g, ', ')
    .replace(/&hellip;/g, '\u2026')
    .replace(/&lsquo;/g, '\u2018')
    .replace(/&rsquo;/g, '\u2019')
    .replace(/&ldquo;/g, '\u201C')
    .replace(/&rdquo;/g, '\u201D')
}

export function stripBoilerplate(text: string): string {
  return text
    .replace(/The post .{1,150} appeared first on .{1,80}\.?\s*$/i, '')
    .replace(/\[\s*&hellip;\s*\]/g, '\u2026')
    .replace(/\[\s*\u2026\s*\]/g, '\u2026')
    .trim()
}

export function scorePositivity(title: string, content: string): number {
  const text = `${title} ${content}`.toLowerCase()
  // A headline that says "isn't good news" or "bad news" carries the phrase
  // inside a negation, so check the negatives before crediting anything.
  if (/is(n.t| not) (a )?(good|uplifting)|no good news|bad news|little to celebrate/
      .test(text)) {
    return 2
  }
  const positiveWords = ['good news', 'breakthrough', 'cure', 'rescue', 'rescued', 'saved', 'hero', 'heroes', 'inspiring', 'amazing', 'incredible', 'milestone', 'record-breaking', 'healing', 'volunteer', 'volunteers', 'donate', 'donated', 'donation', 'hope', 'joy', 'celebrate', 'miracle', 'success', 'discovered', 'discovery', 'innovation', 'progress', 'solution', 'thriving', 'recovery', 'uplift', 'uplifting', 'positive', 'beautiful', 'kindness', 'compassion', 'generosity', 'heartwarming', 'won', 'wins', 'win', 'achievement', 'award', 'awarded', 'protected', 'conservation', 'restored', 'recovered', 'first-ever', 'historic', 'record', 'raise', 'raised', 'helping', 'help', 'saves', 'lives', 'families']
  // Sports and business coverage borrow the words of good news constantly. A
  // headline about a quarterback's knee is not a good news story.
  const noiseMarkers = ['nfl', 'nba', 'mlb', 'nhl', 'premier league', 'touchdown', 'quarterback', 'quarterbacks', 'chiefs', 'seahawks', 'patriots', 'dolphins', 'cowboys', 'packers', 'steelers', 'packers', 'quarterback', 'injury report', 'torn acl', 'acl', 'hamstring', 'rosters', 'playoffs', 'game recap', 'matchup', 'game 2', 'week 1', 'spread', 'betting odds', 'sports', 'stocks', 'earnings', 'shares', 'quarterly results', 'crypto price', 'bitcoin', 'sec ', 'trial', 'verdict', 'impeachment', 'scandal']
  let score = 5
  let positives = 0
  for (const w of positiveWords) if (text.includes(w)) { score += 0.6; positives += 1 }
  for (const w of noiseMarkers) if (text.includes(w)) score -= 2
  for (const w of ['death', 'killed', 'murder', 'war', 'disaster', 'crisis', 'crash', 'tragic', 'corruption', 'scandal', 'abuse', 'terror', 'attack', 'victim', 'violence', 'shooting', 'bomb', 'threat', 'bankrupt', 'collapse']) {
    if (text.includes(w)) score -= 1.5
  }
  // One borrowed word is not good news. Two or more is a real signal.
  if (positives < 2 && score > 7) score = 7
  return Math.max(1, Math.min(10, Math.round(score)))
}


// Positive subreddits
// Dev.to tags
export const POSITIVE_DEVTO_TAGS = [
  'productivity', 'career', 'motivation', 'opensource', 'javascript', 'python', 'webdev'
]

// RSS feeds. Every URL here was verified to return items on 2026-12-01 by
// tools/check_feeds.py. Feeds that 404, 403 or return an empty list are not
// kept: a dead feed is a source that silently feeds nothing.
export const POSITIVE_RSS_FEEDS = [
  { name: 'Good News Network', url: 'https://www.goodnewsnetwork.org/feed/', category: 'general' },
  { name: 'Science Daily', url: 'https://www.sciencedaily.com/rss/all.xml', category: 'science' },
  { name: 'Reasons to be Cheerful', url: 'https://reasonstobecheerful.world/feed/', category: 'general' },
  { name: 'Upworthy', url: 'https://www.upworthy.com/rss', category: 'inspiration' },
  { name: 'Optimist Daily', url: 'https://optimistdaily.com/feed/', category: 'inspiration' },
  { name: 'Tiny Buddha', url: 'https://tinybuddha.com/feed/', category: 'inspiration' },
  { name: 'Upbeat News', url: 'https://upbeatnews.com/feed/', category: 'general' },
  { name: 'Capital FM Kenya', url: 'https://www.capitalfm.co.ke/feed/', category: 'community' },
  { name: 'Standard Media Kenya', url: 'https://www.standardmedia.co.ke/rss/headlines.php', category: 'community' },
  { name: 'The Better India', url: 'https://thebetterindia.com/feed/', category: 'community' },
  { name: 'Karma411', url: 'https://karma411.com/feed/', category: 'inspiration' },
]

// Reddit's JSON API answers 403 from most datacenter addresses, including
// Cloudflare Workers. The calls stay so the source can come back on its own,
// but the health line reports it as quiet rather than pretending it loaded.
export const POSITIVE_REDDIT_SUBS = [
  'UpliftingNews', 'GoodNews', 'MadeMeSmile', 'HumansBeingBros', 'aww',
]

const HACKER_NEWS_URL = 'https://hacker-news.firebaseio.com/v0/'
const MASTODON_INSTANCES = [
  { instance: 'mastodon.social', tag: 'goodnews' },
  { instance: 'mastodon.social', tag: 'uplift' },
  { instance: 'mastodon.social', tag: 'photography' },
  { instance: 'mastodon.social', tag: 'nature' },
  { instance: 'mastodon.social', tag: 'animals' }
]

// X/Twitter positive accounts to fetch from
const X_POSITIVE_ACCOUNTS = [
  'GoodNews_Movement',
  'Positivify',
  'TheHappyBroadcast',
  'goodnewsnetwork',
  'upworthy',
  'goodnewsnetwork'
]

export function categorizeFromTitle(title: string): string {
  const lower = title.toLowerCase()
  if (/science|research|study|discovery|breakthrough|experiment|lab|physics|chemistry|biology|mars|space/.test(lower)) return 'science'
  if (/health|medical|doctor|hospital|cure|therapy|mental health|wellness|exercise|nutrition|diet/.test(lower)) return 'health'
  if (/animal|dog|cat|puppy|kitten|rescue|pet|wildlife|species|endangered|marine|whale|elephant/.test(lower)) return 'animals'
  if (/community|volunteer|helping|neighbor|donation|charity|fund|raise|support|local|neighborhood/.test(lower)) return 'community'
  if (/environment|climate|solar|wind|renewable|carbon|pollution|ocean|forest|conservation|ecosystem|green/.test(lower)) return 'environment'
  if (/culture|art|music|film|theater|dance|museum|heritage|tradition|festival|literary|book/.test(lower)) return 'culture'
  if (/tech|software|code|\bai\b|robot|app|startup|data|digital|cyber|programmer/.test(lower)) return 'tech'
  if (/kenya|nairobi|mombasa|east africa|tanzania|uganda|swahili|african/.test(lower)) return 'community'
  return 'inspiration'
}

class XMLParser {
  private xmlText: string
  constructor(xmlText: string) { this.xmlText = xmlText }
  getElementsByTagName(name: string): Element[] {
    const elements: Element[] = []
    let searchIndex = 0
    while (true) {
      const startIndex = this.xmlText.indexOf(`<${name}`, searchIndex)
      if (startIndex === -1) break
      const endTag = `</${name}>`
      const endIndex = this.xmlText.indexOf(endTag, startIndex)
      if (endIndex === -1) break
      const elementXml = this.xmlText.substring(startIndex, endIndex + endTag.length)
      elements.push(new Element(elementXml, name, this))
      searchIndex = endIndex + endTag.length
    }
    return elements
  }
  getText(): string { return this.xmlText }
}

class Element {
  private xml: string
  private tagName: string
  private parser: XMLParser
  constructor(xml: string, tagName: string, parser: XMLParser) {
    this.xml = xml; this.tagName = tagName; this.parser = parser
  }
  getElementsByTagName(name: string): Element[] {
    const elements: Element[] = []
    const endTag = `</${this.tagName}>`
    const contentStart = this.xml.indexOf('>') + 1
    const contentEnd = this.xml.lastIndexOf(endTag)
    if (contentStart >= contentEnd) return []
    const content = this.xml.substring(contentStart, contentEnd)
    let searchIndex = 0
    while (true) {
      const startIndex = content.indexOf(`<${name}`, searchIndex)
      if (startIndex === -1) break
      const childEndTag = `</${name}>`
      const endIndex = content.indexOf(childEndTag, startIndex)
      if (endIndex === -1) break
      const childXml = content.substring(startIndex, endIndex + childEndTag.length)
      elements.push(new Element(childXml, name, this.parser))
      searchIndex = endIndex + childEndTag.length
    }
    return elements
  }
  get textContent(): string {
    const endTag = `</${this.tagName}>`
    const contentStart = this.xml.indexOf('>') + 1
    const contentEnd = this.xml.lastIndexOf(endTag)
    if (contentStart >= contentEnd) return ''
    let content = this.xml.substring(contentStart, contentEnd)
    if (content.includes('<![CDATA[')) {
      const cdataStart = content.indexOf('<![CDATA[') + 9
      const cdataEnd = content.indexOf(']]>', cdataStart)
      if (cdataEnd !== -1) content = content.substring(cdataStart, cdataEnd)
    }
    return content.trim()
  }
}

export function parseRSSItems(xmlText: string): any[] {
  const items: any[] = []
  try {
    const parser = new XMLParser(xmlText)
    const itemElements = parser.getElementsByTagName('item')
    for (const itemEl of itemElements) {
      const getText = (tagName: string): string => {
        const el = itemEl.getElementsByTagName(tagName)[0]
        return el ? sanitizeHtml(el.textContent || '') : ''
      }
      items.push({
        title: getText('title'),
        link: getText('link'),
        content: getText('content:encoded') || getText('description'),
        contentSnippet: getText('description'),
        pubDate: getText('pubDate'),
        author: getText('author') || getText('dc:creator')
      })
    }
  } catch (e) {
    console.error('RSS parse error:', e)
  }
  return items
}
