import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadNteRange, downloadNteWhole } from '../src/main/update/nteDownload'
import { parseXml, xmlChild, xmlText } from '../src/main/update/nteXml'
import { parseNteReleaseConfig, parseNteResList } from '../src/main/update/nteProtocol'

// These fixtures are generated locally. No real CDN, game file or downloaded
// manifest is used here; the server only proves the Content-Range contract.

const md5 = (data: Buffer): string => createHash('md5').update(data).digest('hex')

// A miniature Pak archive. The official server reports the total archive size
// (163540408 in the observed response), never the selected byte count.
const archive = Buffer.from(Array.from({ length: 4096 }, (_, index) => (index * 37 + 11) % 251))
const archiveMd5 = md5(archive)
const offset = 1001
const size = 733
const rangeEnd = offset + size - 1
const entryBytes = archive.subarray(offset, offset + size)
const entryMd5 = md5(entryBytes)

const dataMd5 = md5(Buffer.from('data'))
const configXml = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<config>',
  '  <ResVersion>1.2.3</ResVersion>',
  '  <ResSize>4096</ResSize>',
  '  <Extra>',
  `    <listHash>${'a'.repeat(32)}</listHash>`,
  `    <diffHash>${'b'.repeat(32)}</diffHash>`,
  '  </Extra>',
  '</config>'
].join('\n')
const resListXml = [
  '<ResList version="1.2.3">',
  `  <Res filename="bin/a.bin" filesize="4" md5="${dataMd5}">`,
  `    <Block index="0" start="0" size="4" md5="${dataMd5}"/>`,
  '  </Res>',
  '</ResList>'
].join('\n')

type Mode =
  | 'ok'
  | 'legacy-total'
  | 'wrong-start'
  | 'wrong-end'
  | 'ignore-range'
  | 'reject-range'
  | 'drop'
  | 'slow'

let server: Server
let baseUrl = ''
let mode: Mode = 'ok'
let ranges: string[] = []
const tempDirs = new Set<string>()

beforeAll(async () => {
  server = createServer((request, response) => {
    response.on('error', () => undefined)
    const path = request.url ?? '/'
    if (path === '/whole.bin') {
      response.writeHead(200, { 'content-length': String(archive.length) })
      response.end(archive)
      return
    }
    if (path !== '/pak.bin') {
      response.writeHead(404)
      response.end()
      return
    }
    const range = request.headers.range ?? ''
    ranges.push(range)
    const match = /^bytes=(\d+)-(\d+)$/.exec(range)
    if (!match) {
      response.writeHead(416, { 'content-range': `bytes */${archive.length}` })
      response.end()
      return
    }
    const start = Number(match[1])
    const end = Number(match[2])
    if (start >= archive.length || end < start) {
      response.writeHead(416, { 'content-range': `bytes */${archive.length}` })
      response.end()
      return
    }
    if (mode === 'ignore-range') {
      response.writeHead(200, { 'content-length': String(archive.length) })
      response.end(archive)
      return
    }
    if (mode === 'reject-range') {
      response.writeHead(416, { 'content-range': `bytes */${archive.length}` })
      response.end()
      return
    }

    const body = archive.subarray(start, end + 1)
    let first = start
    let last = end
    let total = archive.length
    if (mode === 'legacy-total') total = end + 1
    if (mode === 'wrong-start') first = start - 1
    if (mode === 'wrong-end') last = Math.min(end + 1, archive.length - 1)
    const headers = {
      'content-length': String(body.length),
      'content-range': `bytes ${first}-${last}/${total}`
    }
    if (mode === 'drop') {
      // Declare the full range, deliver a prefix, then close the connection.
      response.writeHead(206, { ...headers, connection: 'close' })
      response.write(body.subarray(0, 200))
      setTimeout(() => {
        if (!response.writableEnded) response.end()
      }, 50)
      return
    }
    if (mode === 'slow') {
      response.writeHead(206, headers)
      response.write(body.subarray(0, 200))
      return
    }
    response.writeHead(206, headers)
    response.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (typeof address === 'object' && address) baseUrl = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

afterEach(async () => {
  mode = 'ok'
  ranges = []
  await Promise.all([...tempDirs].map((dir) => fs.rm(dir, { recursive: true, force: true })))
  tempDirs.clear()
})

async function workDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'nte-cdn-')))
  tempDirs.add(dir)
  return dir
}

function startRange(
  dest: string,
  options: {
    signal?: AbortSignal
    archiveSize?: number
    onProgress?: (done: number, total: number) => void
  } = {}
): Promise<void> {
  return downloadNteRange(`${baseUrl}/pak.bin`, dest, offset, size, entryMd5, {
    signal: options.signal ?? new AbortController().signal,
    timeoutMs: 2000,
    onProgress: options.onProgress,
    archiveSize: options.archiveSize ?? archive.length
  })
}

describe('NTE XML document boundaries', () => {
  it('accepts trailing newlines and whitespace after the root element', () => {
    const root = parseXml('<config><ResVersion>1.2.3</ResVersion></config>\r\n\t ')
    expect(root.name).toBe('config')
    expect(xmlText(xmlChild(root, 'ResVersion'))).toBe('1.2.3')
  })

  it('parses official-shaped config and ResList documents ending in a newline', () => {
    expect(parseNteReleaseConfig(configXml + '\n')).toMatchObject({ version: '1.2.3', resSize: 4096 })
    expect(parseNteResList(resListXml + '\n', '1.2.3').files).toHaveLength(1)
  })

  it('allows a trailing comment but still rejects extra roots, text and declarations', () => {
    expect(parseXml('<a/>\n<!-- tail -->\n').name).toBe('a')
    expect(() => parseXml('<a/>\n<b/>')).toThrow(/多个根元素/)
    expect(() => parseXml('<a/>\nstray')).toThrow(/根元素之外的文本/)
    expect(() => parseXml('<a/>\n<!DOCTYPE a>')).toThrow(/DTD/)
    expect(() => parseXml('<a/>\n<![CDATA[x]]>')).toThrow(/CDATA/)
    expect(() => parseXml(' \r\n\t')).toThrow(/缺少根元素/)
    expect(() => parseXml('<a><b/>\n')).toThrow(/元素未闭合/)
  })
})

describe('NTE Pak range downloads', () => {
  it('validates Content-Range against the whole Pak size from the manifest', async () => {
    const dest = join(await workDir(), 'entry.bin')
    await startRange(dest)
    expect(await fs.readFile(dest)).toEqual(entryBytes)
    expect(ranges).toEqual([`bytes=${offset}-${rangeEnd}`])
  })

  it('rejects a Content-Range total of offset+size', async () => {
    mode = 'legacy-total'
    const dest = join(await workDir(), 'entry.bin')
    await expect(startRange(dest)).rejects.toThrow(/下载响应范围与官方清单不符/)
    await expect(fs.stat(dest)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([
    ['start', 'wrong-start'],
    ['end', 'wrong-end']
  ] as const)('rejects a mismatched %s in Content-Range', async (_label, badMode) => {
    mode = badMode
    const dest = join(await workDir(), 'entry.bin')
    await expect(startRange(dest)).rejects.toThrow(/下载响应范围与官方清单不符/)
    await expect(fs.stat(dest)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a 200 response that ignores a partial range', async () => {
    mode = 'ignore-range'
    const dest = join(await workDir(), 'entry.bin')
    await expect(startRange(dest)).rejects.toThrow(/HTTP 200/)
    await expect(fs.stat(dest)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects HTTP 416', async () => {
    mode = 'reject-range'
    const dest = join(await workDir(), 'entry.bin')
    await expect(startRange(dest)).rejects.toThrow(/服务端拒绝下载范围/)
  })

  it('accepts a full 200 response when the whole Pak is requested', async () => {
    mode = 'ignore-range'
    const dest = join(await workDir(), 'pak.bin')
    await downloadNteRange(
      `${baseUrl}/pak.bin`,
      dest,
      0,
      archive.length,
      archiveMd5,
      { signal: new AbortController().signal, timeoutMs: 2000, archiveSize: archive.length }
    )
    expect(await fs.readFile(dest)).toEqual(archive)
  })

  it('keeps whole-range callers working without an explicit archive size', async () => {
    const dest = join(await workDir(), 'whole-range.bin')
    await downloadNteRange(`${baseUrl}/pak.bin`, dest, 0, archive.length, archiveMd5, {
      signal: new AbortController().signal,
      timeoutMs: 2000
    })
    expect(await fs.readFile(dest)).toEqual(archive)
    expect(ranges).toEqual([`bytes=0-${archive.length - 1}`])
  })

  it('resumes from the surviving .part at the exact Pak offset', async () => {
    mode = 'drop'
    const dest = join(await workDir(), 'entry.bin')
    await expect(startRange(dest)).rejects.toThrow()
    const partial = await fs.stat(dest + '.part')
    expect(partial.size).toBeGreaterThan(0)
    expect(partial.size).toBeLessThan(size)

    mode = 'ok'
    await startRange(dest)
    expect(await fs.readFile(dest)).toEqual(entryBytes)
    expect(ranges).toHaveLength(2)
    expect(ranges[1]).toBe(`bytes=${offset + partial.size}-${rangeEnd}`)
  })

  it('keeps the partial bytes on cancellation and resumes afterwards', async () => {
    mode = 'slow'
    const dest = join(await workDir(), 'entry.bin')
    const controller = new AbortController()
    const progress: number[] = []
    await expect(startRange(dest, {
      signal: controller.signal,
      onProgress: (done) => {
        progress.push(done)
        if (done >= 200) controller.abort(new Error('cancel-download'))
      }
    })).rejects.toThrow()
    expect(controller.signal.aborted).toBe(true)
    expect(progress).toContain(200)

    const partial = await fs.stat(dest + '.part')
    expect(partial.size).toBeGreaterThanOrEqual(200)
    expect(partial.size).toBeLessThan(size)

    mode = 'ok'
    await startRange(dest)
    expect(await fs.readFile(dest)).toEqual(entryBytes)
    expect(ranges[1]).toBe(`bytes=${offset + partial.size}-${rangeEnd}`)
  })

  it('rejects a Pak range outside the manifest archive before any request', async () => {
    const dest = join(await workDir(), 'entry.bin')
    const signal = new AbortController().signal
    await expect(downloadNteRange(
      `${baseUrl}/pak.bin`, dest, offset, size, entryMd5, { signal }
    )).rejects.toThrow(/缺少归档总大小/)
    await expect(downloadNteRange(
      `${baseUrl}/pak.bin`, dest, offset, size, entryMd5, { signal, archiveSize: offset + size - 1 }
    )).rejects.toThrow(/下载范围无效/)
    await expect(downloadNteRange(
      `${baseUrl}/pak.bin`, dest, archive.length, 1, md5(Buffer.from('x')), {
        signal, archiveSize: archive.length
      }
    )).rejects.toThrow(/下载范围无效/)
    await expect(downloadNteRange(
      `${baseUrl}/pak.bin`, dest, 0, archive.length + 1, archiveMd5, {
        signal, archiveSize: archive.length
      }
    )).rejects.toThrow(/下载范围无效/)
    expect(ranges).toEqual([])
  })

  it('keeps the whole-source download path unchanged', async () => {
    const dest = join(await workDir(), 'whole.bin')
    const progress: number[] = []
    await downloadNteWhole(`${baseUrl}/whole.bin`, dest, archive.length, archiveMd5, {
      signal: new AbortController().signal,
      timeoutMs: 5000,
      onProgress: (done) => progress.push(done)
    })
    expect(await fs.readFile(dest)).toEqual(archive)
    expect(progress.at(-1)).toBe(archive.length)
  })
})
