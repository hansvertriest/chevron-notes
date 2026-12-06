import { DAY_MINUTES, splitLabels, type Label } from '../domain'

/**
 * Syntax of the command bar, with no knowledge of the board:
 *
 *   chain    = node ( relation node )*
 *   relation = whitespace "/"? "-" name? ">" whitespace?     (no name: a plain link)
 *   node     = "TODO:"? ( "@" query | text ) "?"?    (labels: TODO: a todo, a trailing ? a question)
 *
 * A relation needs a space before the `-`, so `e-mail` or `a->b` stay text.
 * A `/` fans out: `a /-> b /-> c` links both `b` and `c` to `a`.
 *
 * A node that starts with `TODO:` may end with plan tokens, in any order:
 *
 *   estimate = "~" ( N "m" | N "h" ( N "m"? )? | N "." N "h" )     ~30m ~1h ~1h30 ~1h30m ~1.5h
 *   time     = "@" H ( ":" | "." ) MM                               @11:00 @9.30 (24-hour clock)
 *
 * A `?` or `.` may follow the last token: `TODO: x ~15m?` is a question with an estimate.
 * Anything else that starts with `~` or `@` and a digit (`~5`, `@0612345678`) stays text.
 *
 * Anywhere else they are plain text, so existing notes keep their meaning.
 * A node whose whole text is a time (`@10:30`) is not a note reference;
 * any other `@` is, so `@2024 roadmap` and `@3D printer` link notes.
 */

export interface Span {
  start: number
  end: number
}

export interface NodeSegment extends Span {
  kind: 'node'
  /** The text as typed, trimmed, without the `@`. Empty when nothing was typed. */
  text: string
  /** True for an `@reference` to an existing note. */
  ref: boolean
  /** From a leading `TODO:` and a trailing `?`, which are stripped from `text`. */
  labels: Label[]
  /** Plan tokens at the end of a `TODO:` node, stripped from `text`. Absent when there are none. */
  plan?: NodePlan
}

export interface NodePlan {
  /** `~30m`: minutes, a whole number above zero. */
  estimate?: number
  /** `@11:00`: minutes after 00:00. */
  at?: number
  /** Why a plan token can't be read, for example `There is no 25:00 on a clock.` */
  error?: string
}

export interface RelationSegment extends Span {
  kind: 'relation'
  /** Lower-case name, or null for the plain `->` link. */
  name: string | null
  /** True for `/->`: links to the note before the first `/` in a row instead of the previous one. */
  fan: boolean
}

export type Segment = NodeSegment | RelationSegment

const RELATION_TOKEN = /\s+(\/)?-([a-z][a-z0-9_-]*)?>\s*/gi

/** A time (`@11:00`) or an estimate (`~30m`, `~1h30`, `~1.5h`) at the end of the text, after a space. */
const PLAN_TOKEN = /\s+(@\d{1,2}[:.]\d{2}|~\d+(?:\.\d+)?h(?:\d+m?)?|~\d+m)\s*$/i
/** `?` and `.` after the last plan token. */
const TRAILING_PUNCT = /[?.]+\s*$/
/** A node that is nothing but a time, such as `@10:30`. */
const TIME_ONLY = /^@\d{1,2}[:.]\d{2}$/
const TODO_START = /^\s*todo:/i

/** `30m`, `1h`, `1h30`, `1h30m` or `1.5h` in minutes; null when it isn't one of those. */
export function parseEstimate(token: string): number | null {
  const m = /^(?:(\d+)m|(\d+(?:\.\d+)?)h|(\d+)h(\d{1,2})m?)$/i.exec(token)
  if (!m) return null
  if (m[1] !== undefined) return Number(m[1])
  if (m[2] !== undefined) return Math.round(Number(m[2]) * 60)
  const minutes = Number(m[4])
  return minutes < 60 ? Number(m[3]) * 60 + minutes : null
}

/**
 * The note editor's estimate field, with the bar's limits: minutes,
 * undefined when empty, or why it can't be read. A leading `~` is allowed.
 */
export function readEstimateField(field: string): number | undefined | string {
  const raw = field.trim().replace(/^~/, '')
  if (!raw) return undefined
  const minutes = parseEstimate(raw)
  if (minutes === null) return `“${field.trim()}” is not an estimate: try 30m, 1h or 1h30.`
  if (minutes < 1) return 'An estimate is at least a minute.'
  if (minutes > DAY_MINUTES) return 'An estimate fits in a day: 24h at most.'
  return minutes
}

/** `11:00` or `9.30` as minutes after 00:00; an error message when it is not a time on a clock. */
export function parseClock(token: string): number | string {
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(token)
  if (!m) return `“@${token}” is not a time: write it as @11:00.`
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return `There is no ${token} on a clock.`
  return h * 60 + min
}

function readToken(token: string, plan: NodePlan) {
  const body = token.slice(1)
  if (token.startsWith('~')) {
    const minutes = parseEstimate(body)
    if (plan.estimate !== undefined) plan.error ??= 'A todo has one estimate: keep one ~.'
    else if (minutes === null) plan.error ??= `“~${body}” is not an estimate: try ~30m, ~1h or ~1h30.`
    else if (minutes < 1) plan.error ??= 'An estimate is at least a minute.'
    else if (minutes > DAY_MINUTES) plan.error ??= 'An estimate fits in a day: 24h at most.'
    else plan.estimate = minutes
    return
  }
  const at = parseClock(body)
  if (plan.at !== undefined) plan.error ??= 'A todo has one start time: keep one @time.'
  else if (typeof at === 'string') plan.error ??= at
  else plan.at = at
}

/** Strips the plan tokens off the end of a `TODO:` node. */
function splitPlan(raw: string): { rest: string; plan?: NodePlan } {
  if (!TODO_START.test(raw)) return { rest: raw }
  const tokens: string[] = []
  const punct = TRAILING_PUNCT.exec(raw)
  let rest = punct ? raw.slice(0, punct.index) : raw
  for (let m = PLAN_TOKEN.exec(rest); m; m = PLAN_TOKEN.exec(rest)) {
    tokens.unshift(m[1]!)
    rest = rest.slice(0, m.index)
  }
  if (!tokens.length) return { rest: raw }
  const plan: NodePlan = {}
  for (const t of tokens) readToken(t, plan)
  // A `?` after the tokens still makes a question; a `.` just ends the sentence.
  return { rest: punct?.[0].includes('?') ? `${rest}?` : rest, plan }
}

function nodeSegment(input: string, start: number, end: number): NodeSegment {
  const { rest, plan } = splitPlan(input.slice(start, end))
  const { text, labels } = splitLabels(rest)
  const ref = text.startsWith('@') && !TIME_ONLY.test(text)
  return { kind: 'node', text: ref ? text.slice(1).trim() : text, ref, labels, ...(plan ? { plan } : {}), start, end }
}

/** Splits the input into alternating node and relation segments, starting and ending with a node. */
export function parseChain(input: string): Segment[] {
  const segments: Segment[] = []
  let last = 0
  for (const m of input.matchAll(RELATION_TOKEN)) {
    const start = m.index
    const end = start + m[0].length
    segments.push(nodeSegment(input, last, start))
    segments.push({ kind: 'relation', name: m[2]?.toLowerCase() ?? null, fan: !!m[1], start, end })
    last = end
  }
  segments.push(nodeSegment(input, last, input.length))
  return segments
}
