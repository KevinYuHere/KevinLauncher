import type { GachaRecord } from '@shared/types'
import { isGachaInstant } from './gachaTime'
import { asGachaGame } from './newGames'

/**
 * Official CN Endfield gacha history over a user-supplied WebView link.
 *
 * Behaviour was observed from the public official pages:
 * - https://ef-webview.hypergryph.com/page/gacha_char
 * - https://ef-webview.hypergryph.com/page/gacha_weapon
 * and their public bundle `commons.a83b1c.js` (2026-12-02). The records API is:
 * - GET /api/record/char/meta   -> data.tabs
 * - GET /api/record/char        -> data.list / data.hasMore
 * - GET /api/record/weapon/pool -> data[]
 * - GET /api/record/weapon      -> data.list / data.hasMore
 * Query parameters observed there are `lang`, `token` (the page link may call
 * it `u8_token`), `server_id` (the page may call it `server`), `pool_type`,
 * `pool_id`, `pool_ids` for the merged rerun weapon view, and the optional
 * `seq_id` cursor. `seqId` is newest-to-oldest and `hasMore` ends a scope.
 *
 * The MIT-licensed bhaoo/endfield-gacha@b62052191e2b880322e40c05eb80abe636ee47b7
 * `app/composables/gacha/gachaApi.ts` was read only to corroborate those
 * request/response fields and the seqId-based pagination. No source code,
 * fixtures, assets or implementation were copied. This file is an independent
 * implementation; it does not use Starward code, data or components.
 *
 * Security boundary:
 * - only the exact official HTTPS page origin/path is accepted as input;
 * - only the four fixed official API paths are ever requested;
 * - the token is kept in memory for the request query only, never in the
 *   returned account/checkpoint/record objects, errors, logs or disk state;
 * - redirects are refused so a token-bearing request cannot be forwarded;
 * - the account is an explicit role id + server id. A token is never treated
 *   as an identity and a missing id is never guessed.
 *
 * Record mapping keeps the explicit server id, the real pool type/version,
 * `isFree`/`isNew` and the source name in `sourceExtra`. These are provenance
 * for a cross-source identity; they never change the official request or its
 * authentication. Each completed scan also writes
 * `coverage_start_seq`/`coverage_end_seq` (the oldest boundary reached and the
 * newest row), so the stats layer can prove a continuous source range instead
 * of treating the earliest visible row as zero.
 */

const PAGE_HOST = 'ef-webview.hypergryph.com'
const API_ORIGIN = `https://${PAGE_HOST}`
const PAGE_PATHS = new Set(['/page/gacha_char', '/page/gacha_weapon'])
const API_PATHS = {
  characterMeta: '/api/record/char/meta',
  character: '/api/record/char',
  weaponPools: '/api/record/weapon/pool',
  weapon: '/api/record/weapon'
} as const
type ApiPath = (typeof API_PATHS)[keyof typeof API_PATHS]

const LOCALES = new Set([
  'zh-cn', 'en-us', 'ja-jp', 'ko-kr', 'zh-tw', 'es-mx', 'pt-br',
  'fr-fr', 'de-de', 'ru-ru', 'it-it', 'id-id', 'th-th', 'vi-vn'
])
const DEFAULT_LANG = 'zh-cn'
/** The CN WebView renders gachaTs at UTC+8; keep time/timestampMs consistent. */
const SOURCE_TIMEZONE = 8

/**
 * The official page derives a missing tab `poolType` from the tab key. Only
 * the keys/pool types observed in its public bundle are mapped; an unknown
 * key still stops the sync rather than asking the API for a guessed pool.
 */
const CHARACTER_POOL_TYPE_BY_KEY: Record<string, string> = {
  special: 'E_CharacterGachaPoolType_Special',
  rerun: 'E_CharacterGachaPoolType_Rerun',
  joint: 'E_CharacterGachaPoolType_Joint',
  standard: 'E_CharacterGachaPoolType_Standard',
  normal: 'E_CharacterGachaPoolType_Standard',
  beginner: 'E_CharacterGachaPoolType_Beginner',
  newbie: 'E_CharacterGachaPoolType_Beginner',
  extra: 'E_CharacterGachaPoolType_Joint'
}
const JOINT_POOL_TYPE = 'E_CharacterGachaPoolType_Joint'

const MAX_LINK_CHARS = 8192
const MAX_TOKEN_CHARS = 4096
const MAX_UID_CHARS = 64
const MAX_SERVER_ID = 2_147_483_647
const MAX_POOL_TYPE = 128
const MAX_POOL_TEXT = 200
const MAX_POOL_VERSION = 128
const MAX_POOL_VERSION_NUMBER = 2_147_483_647
const MAX_ITEM_ID = 512
const MAX_NAME = 200
const MAX_SEQ_CHARS = 64
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const MAX_POOLS = 500
const MAX_POOL_IDS = 100
const MAX_PAGE_ROWS = 10_000
const MAX_PAGES_PER_SCOPE = 500
const MAX_TOTAL_PAGES = 5_000
const MAX_TOTAL_ROWS = 200_000
const MAX_RECORDS = 100_000
const MAX_CHECKPOINTS = 10_000
const CHECKPOINT_VERSION = 1
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_RETRIES = 2
const DEFAULT_REQUEST_DELAY_MS = 500
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const TOKEN_PATTERN = /^[\x21-\x7e]+$/
const UID_PATTERN = /^[0-9A-Za-z_-]+$/
const DIGITS = /^\d+$/
const SERVER_ID = /^\d{1,10}$/
const PRINTABLE = /^[\x21-\x7e]+$/
const CONTROL = /[\u0000-\u001f\u007f]/

export type EndfieldHistoryMode = 'incremental' | 'full'
export type EndfieldCategory = 'character' | 'weapon'

export type EndfieldHistoryErrorCode =
  | 'invalid-input'
  | 'invalid-link'
  | 'invalid-response'
  | 'checkpoint'
  | 'auth'
  | 'rate-limit'
  | 'business'
  | 'http'
  | 'network'
  | 'timeout'
  | 'too-large'

export class EndfieldHistoryError extends Error {
  readonly code: EndfieldHistoryErrorCode
  readonly status?: number
  readonly businessCode?: number
  /** Internal retry hint; transient network/5xx/timeout errors only. */
  readonly retryable: boolean

  constructor(
    message: string,
    code: EndfieldHistoryErrorCode,
    options: { status?: number; businessCode?: number; retryable?: boolean } = {}
  ) {
    super(message)
    this.name = 'EndfieldHistoryError'
    this.code = code
    this.status = options.status
    this.businessCode = options.businessCode
    this.retryable = options.retryable ?? false
  }
}

/** The account binding is the explicit in-game role id and server id. */
export interface EndfieldAccountBinding {
  game: 'endfield'
  uid: string
  serverId: string
  /** Stable key for persisting while never using the token as an identity. */
  key: string
}

/**
 * A boundary proven by one continuous, successfully completed scan of a
 * single account + API pool scope. `boundarySeqId` is canonical decimal.
 */
export interface EndfieldHistoryCheckpoint {
  version: typeof CHECKPOINT_VERSION
  game: 'endfield'
  accountKey: string
  uid: string
  serverId: string
  category: EndfieldCategory
  /** Character tab pool type, or the weapon pool type (empty when unknown). */
  poolType: string
  /** A single character tab selector or weapon pool id. */
  poolId?: string
  /** Sorted merged rerun weapon pool ids; mutually exclusive with `poolId`. */
  poolIds?: string[]
  /** Stable account + scope key used for a checkpoint map. */
  key: string
  boundarySeqId: string
  /** Epoch milliseconds of the completed scan. */
  completedAt: number
  pages: number
}

export interface EndfieldHistoryInput {
  appId: string
  /** A user-selected official `/page/gacha_char` or `/page/gacha_weapon` URL. */
  url: string
  mode: EndfieldHistoryMode
  signal?: AbortSignal
  /** Trusted checkpoints from this same account; validated before use. */
  checkpoints?: readonly EndfieldHistoryCheckpoint[]
  /** Current in-game role id. Required when the link has no explicit `role_id`. */
  uid?: string
  /** Explicit server id; must agree with the link when both are present. */
  serverId?: string
  /** Test seam. Production callers should omit it. */
  fetchImpl?: FetchLike
  timeoutMs?: number
  retries?: number
  requestDelayMs?: number
  now?: () => number
}

export interface EndfieldHistoryResult {
  account: EndfieldAccountBinding
  records: GachaRecord[]
  /** Only successful scopes; persist records and these together. */
  checkpoints: EndfieldHistoryCheckpoint[]
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

interface LinkParameters {
  token: string
  lang: string
  serverId?: string
  uid?: string
}

interface Scope {
  category: EndfieldCategory
  poolType: string
  poolId?: string
  poolIds?: string[]
}

interface RequestContext {
  token: string
  lang: string
  serverId: string
  signal?: AbortSignal
  fetchImpl: FetchLike
  timeoutMs: number
  retries: number
  requestDelayMs: number
  requestStarted: boolean
  totalPages: number
  totalRows: number
}

interface FetchAttempt {
  response: Response
  signal: AbortSignal
  timedOut: () => boolean
  dispose: () => void
}

interface SourceSeq {
  raw: string
  canonical: string
}

interface PageData {
  list: unknown[]
  hasMore: boolean
}

function fail(
  message: string,
  code: EndfieldHistoryErrorCode,
  options: { status?: number; businessCode?: number; retryable?: boolean } = {}
): never {
  throw new EndfieldHistoryError(message, code, options)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('已取消获取终末地寻访记录', 'AbortError')
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function isRedirectFailure(error: unknown): boolean {
  return error instanceof Error && /redirect/i.test(error.message)
}

function compareSeq(left: string, right: string): number {
  return left.length === right.length ? (left < right ? -1 : left > right ? 1 : 0) : left.length - right.length
}

export function endfieldAccountKey(uid: string, serverId: string): string {
  return JSON.stringify(['endfield', uid, serverId])
}

function checkpointKey(scope: Scope, uid: string, serverId: string): string {
  return JSON.stringify([
    'endfield', uid, serverId, scope.category, scope.poolType,
    scope.poolId ?? '', scope.poolIds ?? []
  ])
}

function normalizeUid(value: unknown, source: 'link' | 'input'): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    fail(source === 'link' ? '链接中的角色 ID 格式无效' : '请填写有效的当前角色 ID', 'invalid-input')
  }
  const text = value.trim()
  if (!text || text.length > MAX_UID_CHARS || !UID_PATTERN.test(text)) {
    fail(source === 'link' ? '链接中的角色 ID 格式无效' : '请填写有效的当前角色 ID', 'invalid-input')
  }
  return text
}

function normalizeServerId(value: unknown, source: 'link' | 'input'): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    fail(source === 'link' ? '链接中的区服格式无效' : '请填写有效的区服 ID', 'invalid-input')
  }
  const text = value.trim()
  const parsed = Number(text)
  if (!SERVER_ID.test(text) || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_SERVER_ID) {
    fail(source === 'link' ? '链接中的区服格式无效' : '请填写有效的区服 ID', 'invalid-input')
  }
  return String(parsed)
}

function uniqueParameter(params: URLSearchParams, names: readonly string[]): string | undefined {
  const values = names.flatMap((name) => params.getAll(name))
  if (values.length === 0) return undefined
  if (new Set(values).size > 1) {
    fail('链接中包含重复或不一致的参数，请重新复制官方页面链接', 'invalid-link')
  }
  return values[0]
}

function linkParameters(url: URL): URLSearchParams {
  const parts: string[] = []
  if (url.search.length > 1) parts.push(url.search.slice(1))
  const hash = url.hash.replace(/^#/, '').split('#')[0]
  if (hash) {
    const queryAt = hash.indexOf('?')
    const candidate = (queryAt >= 0 ? hash.slice(queryAt + 1) : hash).replace(/^\?/, '')
    if (candidate) parts.push(candidate)
  }
  return new URLSearchParams(parts.join('&'))
}

function parsePageLink(input: string): LinkParameters {
  if (typeof input !== 'string' || !input.trim()) {
    fail('请粘贴终末地官方寻访记录页面链接', 'invalid-input')
  }
  const text = input.trim()
  if (text.length > MAX_LINK_CHARS || CONTROL.test(text)) {
    fail('寻访链接过长或包含无效字符，请重新复制官方页面链接', 'invalid-link')
  }

  let url: URL
  try {
    url = new URL(text)
  } catch {
    fail('寻访链接格式无效，请重新复制官方页面链接', 'invalid-link')
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    fail('只接受终末地官方 HTTPS 页面链接', 'invalid-link')
  }
  if (url.hostname !== PAGE_HOST || url.port !== '') {
    fail('链接不是终末地官方寻访记录页面', 'invalid-link')
  }
  const path = url.pathname.length > 1 && url.pathname.endsWith('/')
    ? url.pathname.slice(0, -1)
    : url.pathname
  if (!PAGE_PATHS.has(path)) {
    fail('链接不是终末地官方寻访记录页面（不是任意接口地址）', 'invalid-link')
  }

  const params = linkParameters(url)
  const rawToken = uniqueParameter(params, ['u8_token', 'token'])
  const token = rawToken?.trim()
  if (!token || token.length > MAX_TOKEN_CHARS || !TOKEN_PATTERN.test(token)) {
    fail('链接缺少有效授权，请在游戏内重新打开「寻访记录」并复制链接', 'invalid-link')
  }

  const lang = (uniqueParameter(params, ['lang']) ?? DEFAULT_LANG).trim().toLowerCase() || DEFAULT_LANG
  if (!LOCALES.has(lang)) {
    fail('链接中的语言参数不受官方接口支持', 'invalid-link')
  }

  const serverId = normalizeServerId(
    uniqueParameter(params, ['server_id', 'server']),
    'link'
  )
  const uid = normalizeUid(
    uniqueParameter(params, ['role_id', 'roleId']),
    'link'
  )
  return { token, lang, serverId, uid }
}

function normalizeAppId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(value)) {
    fail('无效的应用编号', 'invalid-input')
  }
  return value
}

function integerOption(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    fail('寻访记录请求参数无效', 'invalid-input')
  }
  return value
}

function pagePath(scope: Scope): ApiPath {
  return scope.category === 'character' ? API_PATHS.character : API_PATHS.weapon
}

function scopeQuery(scope: Scope): Record<string, string> {
  if (scope.category === 'character') {
    const query: Record<string, string> = { pool_type: scope.poolType }
    if (scope.poolId) query.pool_id = scope.poolId
    return query
  }
  if (scope.poolIds?.length) return { pool_ids: scope.poolIds.join(',') }
  if (!scope.poolId) fail('武器卡池缺少池 ID', 'invalid-response')
  return { pool_id: scope.poolId }
}

function apiUrl(path: ApiPath, context: RequestContext, extras: Record<string, string>): string {
  const query = new URLSearchParams()
  query.set('lang', context.lang)
  query.set('token', context.token)
  query.set('server_id', context.serverId)
  for (const [key, value] of Object.entries(extras)) query.set(key, value)
  return `${API_ORIGIN}${path}?${query.toString()}`
}

/** Reject as soon as `signal` aborts, even if a stream read never settles. */
function abortPromise(signal: AbortSignal): { promise: Promise<never>; dispose: () => void } {
  let onAbort: (() => void) | undefined
  const promise = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal))
      return
    }
    onAbort = () => reject(abortReason(signal))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return {
    promise,
    dispose: () => {
      if (onAbort) signal.removeEventListener('abort', onAbort)
    }
  }
}

async function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const abort = abortPromise(signal)
  try {
    return await Promise.race([promise, abort.promise])
  } finally {
    abort.dispose()
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal))
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      reject(abortReason(signal as AbortSignal))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function timeoutFailure(): EndfieldHistoryError {
  return new EndfieldHistoryError(
    '连接终末地官方寻访记录服务超时，请稍后重试',
    'timeout',
    { retryable: true }
  )
}

async function fetchOnce(url: string, context: RequestContext): Promise<FetchAttempt> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, context.timeoutMs)
  const onAbort = (): void => controller.abort(context.signal?.reason)
  const dispose = (): void => {
    clearTimeout(timer)
    context.signal?.removeEventListener('abort', onAbort)
  }
  if (context.signal) {
    if (context.signal.aborted) onAbort()
    else context.signal.addEventListener('abort', onAbort, { once: true })
  }

  try {
    const response = await context.fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT
      }
    })
    if (context.signal?.aborted) throw abortReason(context.signal)
    // The timeout stays armed while the body below is read, so a server that
    // sends headers and then stalls still has a bounded request lifetime.
    return { response, signal: controller.signal, timedOut: () => timedOut, dispose }
  } catch (error) {
    dispose()
    if (context.signal?.aborted) throw abortReason(context.signal)
    if (timedOut) throw timeoutFailure()
    if (isRedirectFailure(error)) {
      fail('终末地官方接口要求重定向，已拒绝携带授权的跳转', 'network')
    }
    if (isAbortError(error)) {
      fail('连接终末地官方寻访记录服务中断，请重试', 'network', { retryable: true })
    }
    throw error
  }
}

function httpFailure(status: number): EndfieldHistoryError {
  if (status === 400) {
    return new EndfieldHistoryError(
      '寻访链接不完整或授权已失效，请在游戏内重新打开「寻访记录」并复制链接',
      'invalid-link',
      { status }
    )
  }
  if (status === 401 || status === 403) {
    return new EndfieldHistoryError(
      '寻访链接已失效，请在游戏内重新打开「寻访记录」并重新复制链接',
      'auth',
      { status }
    )
  }
  if (status === 404) {
    return new EndfieldHistoryError('终末地官方寻访记录接口已变更，请更新启动器', 'http', { status })
  }
  if (status === 429) {
    return new EndfieldHistoryError('终末地官方寻访记录请求过于频繁，请稍后再试', 'rate-limit', { status })
  }
  if (status === 408 || status >= 500) {
    return new EndfieldHistoryError(
      '终末地官方寻访记录服务暂时不可用，请稍后重试',
      'network',
      { status, retryable: true }
    )
  }
  return new EndfieldHistoryError(`终末地官方寻访记录接口返回异常（HTTP ${status}）`, 'http', { status })
}

function businessFailure(code: number): EndfieldHistoryError {
  if (code === 40100) {
    return new EndfieldHistoryError(
      '寻访链接已失效，请在游戏内重新打开「寻访记录」并重新复制链接',
      'auth',
      { businessCode: code }
    )
  }
  if (code === 42900) {
    return new EndfieldHistoryError(
      '终末地官方寻访记录请求过于频繁，请稍后再试',
      'rate-limit',
      { businessCode: code }
    )
  }
  return new EndfieldHistoryError(
    `终末地官方寻访记录接口返回业务错误（代码 ${code}）`,
    'business',
    { businessCode: code }
  )
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const declared = response.headers.get('content-length')
  if (declared && Number(declared) > MAX_RESPONSE_BYTES) {
    fail('终末地官方寻访记录响应异常（数据过大），已停止读取', 'too-large')
  }
  const type = response.headers.get('content-type')?.toLowerCase()
  if (type && !type.includes('json')) {
    fail('终末地官方寻访记录响应类型异常，已停止同步', 'invalid-response')
  }

  let bytes: Uint8Array
  if (!response.body) {
    const all = new Uint8Array(await raceAbort(response.arrayBuffer(), signal))
    if (all.byteLength > MAX_RESPONSE_BYTES) {
      fail('终末地官方寻访记录响应异常（数据过大），已停止读取', 'too-large')
    }
    bytes = all
  } else {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    let done = false
    try {
      for (;;) {
        const chunk = await raceAbort(reader.read(), signal)
        if (chunk.done) {
          done = true
          break
        }
        total += chunk.value.byteLength
        if (total > MAX_RESPONSE_BYTES) {
          fail('终末地官方寻访记录响应异常（数据过大），已停止读取', 'too-large')
        }
        chunks.push(chunk.value)
      }
    } catch (error) {
      if (error instanceof EndfieldHistoryError) throw error
      if (isAbortError(error)) throw error
      fail('读取终末地官方寻访记录响应失败，请稍后重试', 'network', { retryable: true })
    } finally {
      if (!done) void reader.cancel().catch(() => undefined)
      try {
        reader.releaseLock()
      } catch {
        /* already released or cancelled */
      }
    }
    bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
    return JSON.parse(text) as unknown
  } catch {
    fail('终末地官方寻访记录响应不是有效 JSON，已停止同步', 'invalid-response')
  }
}

function parseEnvelope(value: unknown): unknown {
  if (!isRecord(value) || typeof value.code !== 'number' || !Number.isSafeInteger(value.code)) {
    fail('终末地官方寻访记录响应格式异常，已停止同步', 'invalid-response')
  }
  if (value.code !== 0) throw businessFailure(value.code)
  if (!Object.hasOwn(value, 'data')) {
    fail('终末地官方寻访记录响应缺少数据，已停止同步', 'invalid-response')
  }
  return value.data
}

async function requestJson(
  context: RequestContext,
  path: ApiPath,
  extras: Record<string, string>
): Promise<unknown> {
  const url = apiUrl(path, context, extras)
  let last: EndfieldHistoryError | undefined

  for (let attempt = 0; attempt <= context.retries; attempt++) {
    if (context.requestStarted) await sleep(context.requestDelayMs, context.signal)
    context.requestStarted = true
    if (context.signal?.aborted) throw abortReason(context.signal)

    let fetched: FetchAttempt | undefined
    try {
      fetched = await fetchOnce(url, context)
      if (!fetched.response.ok) {
        const error = httpFailure(fetched.response.status)
        void fetched.response.body?.cancel().catch(() => undefined)
        if (!error.retryable || attempt >= context.retries) throw error
        last = error
        continue
      }
      const data = await readJson(fetched.response, fetched.signal)
      if (fetched.timedOut()) throw timeoutFailure()
      return parseEnvelope(data)
    } catch (error) {
      if (context.signal?.aborted) throw abortReason(context.signal)
      const normalized = fetched?.timedOut()
        ? timeoutFailure()
        : error instanceof EndfieldHistoryError
          ? error
          : new EndfieldHistoryError(
            '无法连接终末地官方寻访记录服务，请检查网络后重试',
            'network',
            { retryable: true }
          )
      if (!normalized.retryable || attempt >= context.retries) throw normalized
      last = normalized
    } finally {
      fetched?.dispose()
    }
  }

  throw last ?? new EndfieldHistoryError('终末地官方寻访记录请求失败，请稍后重试', 'network')
}

function readPoolType(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') fail(`${label}格式异常`, 'invalid-response')
  const text = value.trim()
  if (!text) return undefined
  if (text.length > MAX_POOL_TYPE || !PRINTABLE.test(text)) fail(`${label}格式异常`, 'invalid-response')
  return text
}

function readPoolId(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') fail(`${label}格式异常`, 'invalid-response')
  const text = value.trim()
  if (!text || text.length > MAX_POOL_TEXT || !PRINTABLE.test(text) || text.includes(',')) {
    fail(`${label}格式异常`, 'invalid-response')
  }
  return text
}

/**
 * Preserve a real restructured-pool version. It is optional source metadata;
 * `null` means the official row did not supply one. It is only used to keep
 * statistics for different versions of the same pool id apart, never to infer
 * a pool or an account.
 */
function readPoolVersion(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_POOL_VERSION_NUMBER) {
      fail('终末地官方寻访记录卡池版本异常，已停止同步', 'invalid-response')
    }
    return String(value)
  }
  if (typeof value !== 'string') {
    fail('终末地官方寻访记录卡池版本异常，已停止同步', 'invalid-response')
  }
  const text = value.trim()
  if (!text) return undefined
  if (text.length > MAX_POOL_VERSION || !PRINTABLE.test(text)) {
    fail('终末地官方寻访记录卡池版本异常，已停止同步', 'invalid-response')
  }
  return text
}

function readDisplay(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') fail(`${label}格式异常`, 'invalid-response')
  const text = value.trim()
  if (!text) return undefined
  if (text.length > MAX_NAME || CONTROL.test(text)) fail(`${label}格式异常`, 'invalid-response')
  return text
}

function readItemName(values: readonly unknown[], label: string): string {
  for (const value of values) {
    if (value === undefined || value === null || value === '') continue
    const text = readDisplay(value, label)
    if (text && text !== '__unknown_item__') return text
  }
  return ''
}

function readItemId(value: unknown, label: string): string {
  if (typeof value !== 'string') fail(`${label}格式异常`, 'invalid-response')
  const text = value.trim()
  if (!text || text.length > MAX_ITEM_ID || !PRINTABLE.test(text)) {
    fail(`${label}格式异常`, 'invalid-response')
  }
  return text
}

function readSeq(value: unknown): SourceSeq {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_SEQ_CHARS || !DIGITS.test(value)) {
    fail('终末地官方寻访记录缺少有效的序号，已停止同步', 'invalid-response')
  }
  return { raw: value, canonical: value.replace(/^0+(?=\d)/, '') }
}

function readRarity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 6) {
    fail('终末地官方寻访记录稀有度异常，已停止同步', 'invalid-response')
  }
  return value
}

function readTimestamp(value: unknown): number {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  if (typeof text !== 'string' || !/^\d{13}$/.test(text)) {
    fail('终末地官方寻访记录时间异常，已停止同步', 'invalid-response')
  }
  const instant = Number(text)
  if (!Number.isSafeInteger(instant) || !isGachaInstant(instant)) {
    fail('终末地官方寻访记录时间异常，已停止同步', 'invalid-response')
  }
  return instant
}

function formatSourceTime(instant: number): string {
  const date = new Date(instant + SOURCE_TIMEZONE * 3_600_000)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
}

function assertScopePool(scope: Scope, poolId: string): void {
  if (scope.category === 'character') {
    if (scope.poolId && poolId !== scope.poolId) {
      fail('官方接口返回了其他角色卡池的记录，已停止同步', 'invalid-response')
    }
    return
  }
  if (scope.poolIds?.length) {
    if (!scope.poolIds.includes(poolId)) {
      fail('官方接口返回了其他武器卡池的记录，已停止同步', 'invalid-response')
    }
    return
  }
  if (poolId !== scope.poolId) {
    fail('官方接口返回了其他武器卡池的记录，已停止同步', 'invalid-response')
  }
}

function toRecord(
  row: RequestRow,
  scope: Scope,
  account: EndfieldAccountBinding,
  appId: string,
  lang: string
): GachaRecord | undefined {
  const kind = row.raw.kind
  if (kind !== undefined && kind !== null && typeof kind !== 'string') {
    fail('终末地官方寻访记录类型异常，已停止同步', 'invalid-response')
  }
  if (typeof kind === 'string' && kind.toLowerCase().startsWith('gift')) {
    // Gifts are not pulls. They still advance the cursor/checkpoint above.
    return undefined
  }

  const poolId = readPoolId(row.raw.poolId, '记录卡池 ID')
  if (!poolId) fail('终末地官方寻访记录缺少卡池 ID，已停止同步', 'invalid-response')
  assertScopePool(scope, poolId)

  const poolName = readDisplay(row.raw.poolName, '记录卡池名称')
  if (!poolName) fail('终末地官方寻访记录缺少卡池名称，已停止同步', 'invalid-response')
  const rarity = readRarity(row.raw.rarity)
  const timestampMs = readTimestamp(row.raw.gachaTs)
  const isNew = row.raw.isNew
  if (isNew !== undefined && typeof isNew !== 'boolean') {
    fail('终末地官方寻访记录标记异常，已停止同步', 'invalid-response')
  }
  const isFree = row.raw.isFree
  if (isFree !== undefined && typeof isFree !== 'boolean') {
    fail('终末地官方寻访记录标记异常，已停止同步', 'invalid-response')
  }
  const poolVersion = readPoolVersion(row.raw.poolVersion)

  const character = scope.category === 'character'
  const itemId = readItemId(
    character ? row.raw.charId : row.raw.weaponId,
    character ? '干员 ID' : '武器 ID'
  )
  const itemName = readItemName(
    character ? [row.raw.charName, row.raw.nameText] : [row.raw.weaponName, row.raw.nameText],
    character ? '干员名称' : '武器名称'
  )

  const id = `endfield:${account.uid}:${scope.category}:${poolId}:${row.seq.raw}`
  if (id.length > MAX_ITEM_ID) fail('终末地寻访记录 ID 过长，已停止同步', 'invalid-response')

  const sourceExtra: Record<string, string | number | boolean> = {
    source: 'endfield_official_page',
    server_id: account.serverId
  }
  if (scope.poolType) sourceExtra.pool_type = scope.poolType
  if (isNew !== undefined) sourceExtra.is_new = isNew
  if (isFree !== undefined) {
    sourceExtra.is_free = isFree
    // A supplied false is a known paid pull, not a missing free marker.
    sourceExtra.free_status_known = true
  }
  if (poolVersion !== undefined) sourceExtra.pool_version = poolVersion

  return {
    id,
    appId,
    game: asGachaGame('endfield'),
    uid: account.uid,
    gachaType: scope.category,
    poolId,
    bannerName: poolName,
    itemId,
    itemName,
    rankType: rarity,
    time: formatSourceTime(timestampMs),
    timestampMs,
    timezone: SOURCE_TIMEZONE,
    lang,
    gachaId: poolId,
    seq: row.seq.raw,
    count: 1,
    sourceExtra
  }
}

interface RequestRow {
  seq: SourceSeq
  raw: Record<string, unknown>
}

function readRequestRows(page: PageData): RequestRow[] {
  if (page.list.length > MAX_PAGE_ROWS) {
    fail('终末地官方寻访记录单页数据过大，已停止同步', 'invalid-response')
  }
  const rows: RequestRow[] = []
  let previous: string | undefined
  for (const raw of page.list) {
    if (!isRecord(raw)) fail('终末地官方寻访记录结构异常，已停止同步', 'invalid-response')
    const seq = readSeq(raw.seqId)
    if (previous !== undefined && compareSeq(seq.canonical, previous) >= 0) {
      fail('终末地官方寻访记录出现重复或倒序的序号，已停止同步', 'invalid-response')
    }
    previous = seq.canonical
    rows.push({ seq, raw })
  }
  return rows
}

async function readCharacterScopes(context: RequestContext): Promise<Scope[]> {
  const data = await requestJson(context, API_PATHS.characterMeta, {})
  if (!isRecord(data) || !Array.isArray(data.tabs)) {
    fail('终末地官方角色寻访目录格式异常，已停止同步', 'invalid-response')
  }
  if (data.tabs.length === 0) {
    fail('终末地官方角色寻访目录为空，请稍后重试', 'invalid-response')
  }
  if (data.tabs.length > MAX_POOLS) {
    fail('终末地官方角色寻访目录数量异常，已停止同步', 'invalid-response')
  }

  const scopes: Scope[] = []
  const seen = new Set<string>()
  for (const raw of data.tabs) {
    if (!isRecord(raw)) fail('终末地官方角色寻访目录格式异常，已停止同步', 'invalid-response')
    let poolType = readPoolType(raw.poolType, '角色卡池类型')
    if (!poolType) {
      const key = readPoolType(raw.key, '角色卡池键')
      poolType = key
        ? key.startsWith('joint:') ? JOINT_POOL_TYPE : CHARACTER_POOL_TYPE_BY_KEY[key]
        : undefined
    }
    if (!poolType) fail('终末地官方角色寻访目录缺少卡池类型，已停止同步', 'invalid-response')
    const poolId = readPoolId(raw.poolId, '角色卡池 ID')
    const signature = `${poolType}\u0000${poolId ?? ''}`
    if (seen.has(signature)) continue
    seen.add(signature)
    scopes.push({ category: 'character', poolType, poolId })
  }
  if (scopes.length === 0) {
    fail('终末地官方角色寻访目录为空，请稍后重试', 'invalid-response')
  }
  return scopes
}

interface WeaponPool {
  poolId: string
  poolType: string
}

async function readWeaponScopes(context: RequestContext): Promise<Scope[]> {
  const data = await requestJson(context, API_PATHS.weaponPools, {})
  if (!Array.isArray(data)) {
    fail('终末地官方武器申领目录格式异常，已停止同步', 'invalid-response')
  }
  if (data.length > MAX_POOLS) {
    fail('终末地官方武器申领目录数量异常，已停止同步', 'invalid-response')
  }

  const pools: WeaponPool[] = []
  const seen = new Map<string, string>()
  for (const raw of data) {
    if (!isRecord(raw)) fail('终末地官方武器申领目录格式异常，已停止同步', 'invalid-response')
    const poolId = readPoolId(raw.poolId, '武器卡池 ID')
    if (!poolId) fail('终末地官方武器申领目录缺少池 ID，已停止同步', 'invalid-response')
    const poolType = readPoolType(raw.poolType, '武器卡池类型') ?? ''
    const previous = seen.get(poolId)
    if (previous !== undefined) {
      if (previous !== poolType) {
        fail('终末地官方武器申领目录存在冲突的卡池类型，已停止同步', 'invalid-response')
      }
      continue
    }
    seen.set(poolId, poolType)
    pools.push({ poolId, poolType })
  }

  const rerun = pools.filter((pool) => pool.poolType === 'rerun')
  const scopes: Scope[] = []
  if (rerun.length > 0) {
    const poolIds = [...new Set(rerun.map((pool) => pool.poolId))].sort()
    if (poolIds.length > MAX_POOL_IDS) {
      fail('终末地官方武器申领重构池数量异常，已停止同步', 'invalid-response')
    }
    scopes.push({ category: 'weapon', poolType: 'rerun', poolIds })
  }
  for (const pool of pools) {
    if (pool.poolType === 'rerun') continue
    scopes.push({ category: 'weapon', poolType: pool.poolType, poolId: pool.poolId })
  }
  return scopes
}

async function readPage(context: RequestContext, scope: Scope, cursor?: string): Promise<PageData> {
  const extras = scopeQuery(scope)
  if (cursor !== undefined) extras.seq_id = cursor
  const data = await requestJson(context, pagePath(scope), extras)
  if (!isRecord(data) || !Array.isArray(data.list) || typeof data.hasMore !== 'boolean') {
    fail('终末地官方寻访记录分页格式异常，已停止同步', 'invalid-response')
  }
  return { list: data.list, hasMore: data.hasMore }
}

interface FetchedScope {
  records: GachaRecord[]
  checkpoint?: EndfieldHistoryCheckpoint
}

async function fetchScope(
  context: RequestContext,
  scope: Scope,
  account: EndfieldAccountBinding,
  appId: string,
  oldBoundary: string | undefined,
  completedAt: number
): Promise<FetchedScope> {
  const boundary = oldBoundary
  const records: GachaRecord[] = []
  let cursor: string | undefined
  let previousPageLast: string | undefined
  let newest: SourceSeq | undefined
  let oldest: string | undefined
  let pages = 0

  for (;;) {
    if (pages >= MAX_PAGES_PER_SCOPE) {
      fail('终末地官方寻访记录分页数量异常，已停止同步', 'invalid-response')
    }
    const page = await readPage(context, scope, cursor)
    pages++
    context.totalPages++
    if (context.totalPages > MAX_TOTAL_PAGES) {
      fail('终末地官方寻访记录分页总量异常，已停止同步', 'invalid-response')
    }

    if (page.list.length === 0) {
      if (page.hasMore) {
        fail('终末地官方寻访记录分页状态异常，已停止同步', 'invalid-response')
      }
      break
    }

    const rows = readRequestRows(page)
    const first = rows[0].seq
    if (previousPageLast !== undefined && compareSeq(first.canonical, previousPageLast) >= 0) {
      fail('终末地官方寻访记录分页游标重复或倒序，已停止同步', 'invalid-response')
    }
    if (newest === undefined) newest = first

    let reachedBoundary = false
    for (const row of rows) {
      context.totalRows++
      if (context.totalRows > MAX_TOTAL_ROWS) {
        fail('终末地官方寻访记录数量异常，已停止同步', 'invalid-response')
      }
      // This row (including the previous boundary itself) is covered by this
      // successful scan. The range is kept on the records so the stats layer
      // can prove continuity without assuming the earliest visible row is 0.
      oldest = row.seq.canonical
      if (boundary !== undefined && compareSeq(row.seq.canonical, boundary) <= 0) {
        reachedBoundary = true
        break
      }
      const record = toRecord(
        { seq: row.seq, raw: row.raw },
        scope,
        account,
        appId,
        context.lang
      )
      if (record) {
        if (records.length >= MAX_RECORDS) {
          fail('终末地官方寻访记录超过本地限制，已停止同步', 'invalid-response')
        }
        records.push(record)
      }
    }

    previousPageLast = rows[rows.length - 1].seq.canonical
    if (reachedBoundary) break
    if (!page.hasMore) break
    cursor = rows[rows.length - 1].seq.raw
  }

  let nextBoundary: string | undefined
  if (newest !== undefined) {
    nextBoundary = boundary === undefined || compareSeq(newest.canonical, boundary) > 0
      ? newest.canonical
      : boundary
  } else if (boundary !== undefined) {
    nextBoundary = boundary
  }

  if (oldest !== undefined && newest !== undefined) {
    for (const record of records) {
      record.sourceExtra = {
        ...record.sourceExtra,
        coverage_start_seq: oldest,
        coverage_end_seq: newest.canonical
      }
    }
  }

  const checkpoint = nextBoundary === undefined
    ? undefined
    : {
      version: CHECKPOINT_VERSION,
      game: 'endfield',
      accountKey: account.key,
      uid: account.uid,
      serverId: account.serverId,
      category: scope.category,
      poolType: scope.poolType,
      ...(scope.poolId ? { poolId: scope.poolId } : {}),
      ...(scope.poolIds ? { poolIds: [...scope.poolIds] } : {}),
      key: checkpointKey(scope, account.uid, account.serverId),
      boundarySeqId: nextBoundary,
      completedAt,
      pages
    } satisfies EndfieldHistoryCheckpoint

  return { records, checkpoint }
}

interface ValidCheckpoint {
  boundarySeqId: string
}

function readCheckpointScope(raw: Record<string, unknown>): Scope {
  const category = raw.category
  if (category !== 'character' && category !== 'weapon') {
    fail('本地终末地寻访检查点类型无效，已停止同步', 'checkpoint')
  }
  const poolType = raw.poolType
  if (typeof poolType !== 'string' || poolType.length > MAX_POOL_TYPE || CONTROL.test(poolType)) {
    fail('本地终末地寻访检查点卡池类型无效，已停止同步', 'checkpoint')
  }
  if (category === 'character' && !poolType) {
    fail('本地终末地寻访检查点卡池类型无效，已停止同步', 'checkpoint')
  }
  const poolId = raw.poolId === undefined ? undefined : readCheckpointPoolId(raw.poolId)
  const poolIds = raw.poolIds === undefined ? undefined : readCheckpointPoolIds(raw.poolIds)
  if (poolId && poolIds) {
    fail('本地终末地寻访检查点卡池范围无效，已停止同步', 'checkpoint')
  }
  if (category === 'character' && poolIds) {
    fail('本地终末地寻访检查点卡池范围无效，已停止同步', 'checkpoint')
  }
  if (category === 'weapon' && !poolId && !poolIds) {
    fail('本地终末地寻访检查点卡池范围无效，已停止同步', 'checkpoint')
  }
  return {
    category,
    poolType,
    ...(poolId ? { poolId } : {}),
    ...(poolIds ? { poolIds } : {})
  }
}

function readCheckpointPoolId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > MAX_POOL_TEXT ||
      !PRINTABLE.test(value) || value.includes(',')) {
    fail('本地终末地寻访检查点卡池 ID 无效，已停止同步', 'checkpoint')
  }
  return value
}

function readCheckpointPoolIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_POOL_IDS) {
    fail('本地终末地寻访检查点卡池列表无效，已停止同步', 'checkpoint')
  }
  const result = value.map(readCheckpointPoolId)
  const sorted = [...new Set(result)].sort()
  if (sorted.length !== result.length || sorted.some((id, index) => id !== result[index])) {
    fail('本地终末地寻访检查点卡池列表无效，已停止同步', 'checkpoint')
  }
  return sorted
}

function readCheckpoints(
  value: unknown,
  account: EndfieldAccountBinding
): Map<string, ValidCheckpoint> {
  const result = new Map<string, ValidCheckpoint>()
  if (value === undefined) return result
  if (!Array.isArray(value) || value.length > MAX_CHECKPOINTS) {
    fail('本地终末地寻访检查点格式无效，已停止同步', 'checkpoint')
  }

  for (const raw of value) {
    if (!isRecord(raw)) {
      fail('本地终末地寻访检查点格式无效，已停止同步', 'checkpoint')
    }
    if (raw.uid !== account.uid || raw.serverId !== account.serverId) {
      // A store may contain other accounts; they must never influence this one.
      continue
    }
    if (raw.version !== CHECKPOINT_VERSION || raw.game !== 'endfield') {
      fail('本地终末地寻访检查点版本无效，已停止同步', 'checkpoint')
    }
    if (raw.accountKey !== account.key) {
      fail('本地终末地寻访检查点帐号绑定不一致，已停止同步', 'checkpoint')
    }
    const scope = readCheckpointScope(raw)
    const key = checkpointKey(scope, account.uid, account.serverId)
    if (raw.key !== key) {
      fail('本地终末地寻访检查点帐号或卡池不匹配，已停止同步', 'checkpoint')
    }
    if (typeof raw.boundarySeqId !== 'string' || raw.boundarySeqId.length === 0 ||
        raw.boundarySeqId.length > MAX_SEQ_CHARS || !DIGITS.test(raw.boundarySeqId)) {
      fail('本地终末地寻访检查点边界无效，已停止同步', 'checkpoint')
    }
    const boundary = raw.boundarySeqId.replace(/^0+(?=\d)/, '')
    const completedAt = raw.completedAt
    const pages = raw.pages
    if (typeof completedAt !== 'number' || !Number.isSafeInteger(completedAt) || completedAt < 0 ||
        typeof pages !== 'number' || !Number.isSafeInteger(pages) || pages < 1) {
      fail('本地终末地寻访检查点进度无效，已停止同步', 'checkpoint')
    }
    if (result.has(key)) {
      fail('本地终末地寻访检查点重复，已停止同步', 'checkpoint')
    }
    result.set(key, { boundarySeqId: boundary })
  }
  return result
}

/** Validate an entire stored account; unlike a fetch, every row must belong to it. */
export function validateEndfieldAccountCheckpoints(uid: string, serverId: string, values: unknown[]): void {
  if (normalizeUid(uid, 'input') !== uid || normalizeServerId(serverId, 'input') !== serverId) {
    fail('终末地同步检查点账号标识无效', 'checkpoint')
  }
  const accepted = readCheckpoints(values, { game: 'endfield', uid, serverId, key: endfieldAccountKey(uid, serverId) })
  if (accepted.size !== values.length) fail('终末地同步检查点包含其他账号的数据', 'checkpoint')
}

function mergeRecord(
  output: GachaRecord[],
  seen: Map<string, GachaRecord>,
  record: GachaRecord
): void {
  const key = JSON.stringify([record.gachaType, record.poolId, record.seq])
  const previous = seen.get(key)
  if (previous) {
    if (previous.itemId !== record.itemId || previous.timestampMs !== record.timestampMs ||
        previous.rankType !== record.rankType || previous.bannerName !== record.bannerName) {
      fail('官方接口在不同卡池返回了冲突的同一记录，已停止同步', 'invalid-response')
    }
    return
  }
  if (output.length >= MAX_RECORDS) {
    fail('终末地官方寻访记录超过本地限制，已停止同步', 'invalid-response')
  }
  seen.set(key, record)
  output.push(record)
}

/**
 * Fetch all currently available Endfield character and weapon history.
 *
 * The caller must pass the current in-game role id (or a link containing an
 * explicit `role_id`) and a server id. The function never derives identity
 * from the token, never guesses a missing id, and never writes anything.
 *
 * Records and checkpoints are returned together only after every enumerated
 * scope completed successfully. Callers should persist both in one atomic
 * write and advance no checkpoint when this function throws.
 */
export async function fetchEndfieldHistory(input: EndfieldHistoryInput): Promise<EndfieldHistoryResult> {
  if (!input || typeof input !== 'object') {
    fail('缺少终末地寻访记录参数', 'invalid-input')
  }
  const appId = normalizeAppId(input.appId)
  if (input.mode !== 'incremental' && input.mode !== 'full') {
    fail('请选择增量或全量获取', 'invalid-input')
  }
  const mode = input.mode
  const link = parsePageLink(input.url)
  const uid = normalizeUid(input.uid, 'input') ?? link.uid
  const serverId = normalizeServerId(input.serverId, 'input') ?? link.serverId
  if (!uid) {
    fail('链接没有角色 ID，请填写当前角色 ID 后再获取；不会猜测或复用其他账号的身份', 'invalid-input')
  }
  if (!serverId) {
    fail('链接没有区服，请填写当前区服 ID 后再获取', 'invalid-input')
  }
  if (input.uid !== undefined && link.uid !== undefined && normalizeUid(input.uid, 'input') !== link.uid) {
    fail('链接中的角色 ID 与填写的不一致，已停止同步', 'invalid-input')
  }
  if (input.serverId !== undefined && link.serverId !== undefined &&
      normalizeServerId(input.serverId, 'input') !== link.serverId) {
    fail('链接中的区服与填写的不一致，已停止同步', 'invalid-input')
  }

  const timeoutMs = integerOption(input.timeoutMs, DEFAULT_TIMEOUT_MS, 1, 120_000)
  const retries = integerOption(input.retries, DEFAULT_RETRIES, 0, 5)
  const requestDelayMs = integerOption(input.requestDelayMs, DEFAULT_REQUEST_DELAY_MS, 0, 10_000)
  const fetchImpl = input.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    fail('当前环境不支持获取终末地寻访记录', 'invalid-input')
  }
  const now = input.now ?? Date.now
  if (typeof now !== 'function') fail('终末地寻访记录时间参数无效', 'invalid-input')
  if (input.signal?.aborted) throw abortReason(input.signal)

  const account: EndfieldAccountBinding = {
    game: 'endfield',
    uid,
    serverId,
    key: endfieldAccountKey(uid, serverId)
  }
  const old = mode === 'incremental'
    ? readCheckpoints(input.checkpoints, account)
    : new Map<string, ValidCheckpoint>()
  const completedAt = Math.floor(now())
  if (!Number.isSafeInteger(completedAt) || completedAt < 0) {
    fail('终末地寻访记录时间参数无效', 'invalid-input')
  }

  const context: RequestContext = {
    token: link.token,
    lang: link.lang,
    serverId,
    signal: input.signal,
    fetchImpl,
    timeoutMs,
    retries,
    requestDelayMs,
    requestStarted: false,
    totalPages: 0,
    totalRows: 0
  }

  const characterScopes = await readCharacterScopes(context)
  const weaponScopes = await readWeaponScopes(context)
  const scopes = [...characterScopes, ...weaponScopes]

  const records: GachaRecord[] = []
  const seen = new Map<string, GachaRecord>()
  const checkpoints: EndfieldHistoryCheckpoint[] = []

  for (const scope of scopes) {
    if (input.signal?.aborted) throw abortReason(input.signal)
    const key = checkpointKey(scope, uid, serverId)
    const fetched = await fetchScope(
      context,
      scope,
      account,
      appId,
      old.get(key)?.boundarySeqId,
      completedAt
    )
    for (const record of fetched.records) mergeRecord(records, seen, record)
    if (fetched.checkpoint) checkpoints.push(fetched.checkpoint)
  }

  if (input.signal?.aborted) throw abortReason(input.signal)
  return { account, records, checkpoints }
}
