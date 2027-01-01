import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  decodeNteResList,
  decodeNteResListUnverified,
  encodeNteResList,
  parseNtePatcherConfig,
  parseNteReleaseConfig,
  parseNteResList,
  readZipEntries,
  type NteBlock,
  type NteFileEntry,
  type NteTarget
} from '../src/main/update/nteProtocol'
import { nteCachePath, loadNteState, NTE_SDK_DIR } from '../src/main/update/nteInstall'
import {
  createNteCommit,
  finishNteCommit,
  readNteCommitJournal
} from '../src/main/update/nteCommit'
import { getNteUpdateInfo, runNteUpdate } from '../src/main/update/nteUpdate'
import { downloadNteBlocks, downloadNteRange } from '../src/main/update/nteDownload'
import { parseXml } from '../src/main/update/nteXml'
import { ProcessTree } from '../src/main/services/processTree'
import type { NativeGameUpdateContext } from '../src/main/update/nativeGameUpdate'
import type { AppEntry, UpdateStatus } from '../src/shared/types'

/**
 * Test-only network seam at the shared NTE downloader boundary. Metadata still
 * goes through the real `fetch` stub and every cache byte is hashed by the real
 * transfer executor; only the HTTP transfer into the cache is supplied by the
 * fixture. This lets the update entrypoint run without touching official hosts.
 */
const transferNetwork = vi.hoisted(() => ({
  entries: new Map<string, Buffer>(),
  calls: [] as string[],
  fail: false
}))

vi.mock('../src/main/update/nteDownload', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/update/nteDownload')>()
  return {
    ...actual,
    downloadNteEntry: async (
      root: string,
      entry: { md5: string; size: number },
      _roots: readonly string[],
      _branch: string,
      signal: AbortSignal
    ) => {
      signal.throwIfAborted()
      const md5 = entry.md5.toLowerCase()
      transferNetwork.calls.push(md5)
      if (transferNetwork.fail) throw new Error(`test network disabled for ${md5}.${entry.size}`)
      const data = transferNetwork.entries.get(md5)
      if (!data || data.length !== entry.size) throw new Error('没有测试下载数据：' + md5)
      const { promises: fsp } = await import('node:fs')
      const { dirname, join } = await import('node:path')
      const dest = join(root, '.kl-nte', 'cache', `${md5}.${entry.size}`)
      await fsp.mkdir(dirname(dest), { recursive: true })
      const part = dest + '.part'
      await fsp.writeFile(part, data)
      await fsp.rename(part, dest)
    }
  }
})

/**
 * Test-only process seam for the bundled Windows hpatchz binary. On Windows the
 * native executable runs as before; on other platforms (or when the local
 * KL_TEST_NTE_HPDIFF_SEAM=1 flag exercises it) only the launch is replaced.
 * Every produced target is still verified against the official manifest by
 * production code; unknown/malformed patches are rejected so the real fallback
 * path remains under test.
 */
const hdiffProcess = vi.hoisted(() => ({
  portable: process.env.KL_TEST_NTE_HPDIFF_SEAM === '1',
  fixtures: new Map<string, { sourceMd5: string; sourceSize: number; target: Buffer }>()
}))

vi.mock('../src/main/services/taskProcess', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/services/taskProcess')>()
  return {
    ...actual,
    runTaskProcess: async (
      executable: string,
      args: string[],
      options: { signal?: AbortSignal; cwd?: string; windowsVerbatimArguments?: boolean } = {}
    ) => {
      if (process.platform === 'win32' && !hdiffProcess.portable) {
        return actual.runTaskProcess(executable, args, options)
      }
      options.signal?.throwIfAborted()
      const expectedExecutable = resolve(process.cwd(), 'resources', 'hpatchz.exe')
      if (resolve(executable) !== expectedExecutable) {
        throw new Error(`test hpatchz seam: unexpected executable ${executable}`)
      }
      if (args.length !== 4 || args[0] !== '-f') {
        throw new Error('test hpatchz seam: unexpected hpatchz arguments')
      }
      const [sourcePath, patchPath, outputPath] = args.slice(1)
      if (![sourcePath, patchPath, outputPath].every((path) => isAbsolute(path))) {
        throw new Error('test hpatchz seam: hpatchz file arguments must be absolute')
      }
      const [source, patch] = await Promise.all([fs.readFile(sourcePath), fs.readFile(patchPath)])
      const fixture = hdiffProcess.fixtures.get(`${md5(patch)}.${patch.length}`)
      if (!fixture) throw new Error('test hpatchz seam: unknown synthetic patch')
      if (source.length !== fixture.sourceSize || md5(source) !== fixture.sourceMd5) {
        throw new Error('test hpatchz seam: source does not match the synthetic fixture')
      }
      await fs.writeFile(outputPath, fixture.target)
    }
  }
})

const tempRoots: string[] = []
const servers: Server[] = []

async function tempDir(): Promise<string> {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-nte-'))
  tempRoots.push(root)
  return root
}

afterEach(async () => {
  transferNetwork.entries.clear()
  transferNetwork.calls.length = 0
  transferNetwork.fail = false
  hdiffProcess.fixtures.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

function md5(data: Buffer | string): string {
  return createHash('md5').update(data).digest('hex')
}

function crc32(data: Buffer): number {
  let value = 0xffffffff
  for (const byte of data) {
    value ^= byte
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  }
  return (value ^ 0xffffffff) >>> 0
}

/**
 * HDiff's packed integer is big-endian: the first group has (7 - tagBits)
 * significant bits, every following group has 7. The high bit of each
 * non-final byte (bit 7 - tagBits of the first byte) continues the value.
 */
function hdiffTagged(value: number, tag: number, bits: number): number[] {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('invalid HDIFF integer')
  const lowBits = 7 - bits
  const lowMask = (1 << lowBits) - 1
  const tail: number[] = []
  let remaining = value
  while (remaining > lowMask) {
    tail.unshift(remaining & 0x7f)
    remaining = Math.floor(remaining / 128)
  }
  const out = [remaining, ...tail]
  for (let index = 0; index < out.length - 1; index++) out[index] |= 1 << lowBits
  out[0] |= tag << (8 - bits)
  return out
}

function hdiffVarint(value: number): number[] {
  return hdiffTagged(value, 0, 0)
}

/**
 * Minimal uncompressed HDIFF13 fixture: one cover copies the entire old file,
 * then a literal tail is appended. hpatchz accepts this format and the fixture
 * stays small enough that tests do not need a real game asset.
 */
function makeHdiff(oldData: Buffer, tail: Buffer): Buffer {
  if (oldData.length === 0 || tail.length === 0) throw new Error('empty HDIFF fixture')
  const targetSize = oldData.length + tail.length
  const covers = Buffer.from([
    ...hdiffTagged(0, 0, 1), // old position delta from 0
    ...hdiffVarint(0), // literal bytes before the cover
    ...hdiffVarint(oldData.length) // bytes copied from the old file
  ])
  const controls = Buffer.from([
    ...hdiffTagged(oldData.length - 1, 0, 2), // add zero to the copied bytes
    ...hdiffTagged(tail.length - 1, 0, 2) // skip the literal tail
  ])
  const header: number[] = [...Buffer.from('HDIFF13&\0', 'binary')]
  for (const value of [targetSize, oldData.length, 1]) header.push(...hdiffVarint(value))
  for (const size of [covers.length, controls.length, 0, tail.length]) {
    header.push(...hdiffVarint(size), 0)
  }
  return Buffer.concat([Buffer.from(header), covers, controls, tail])
}

/** Minimal stored ZIP writer used only by the offline fixtures. */
function zipStore(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(entry.data.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, entry.data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(entry.data.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + entry.data.length
  }
  const centralData = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralData.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, centralData, eocd])
}

function resListXml(version: string, files: { path: string; data: Buffer }[], blocks?: NteBlock[]): string {
  return `<?xml version="1.0" ?>\n<ResList version="${version}" tag="baseTag">\n` +
    files.map((file) =>
      `<Res filename="${file.path}" filesize="${file.data.length}" md5="${md5(file.data)}"` +
      `${blocks ? ' blockSize="2"' : ''}>${blocks ? blocks.map((block) =>
        `<Block index="${block.index}" start="${block.start}" size="${block.size}" md5="${block.md5}"/>`
      ).join('') : ''}</Res>`
    ).join('\n') + '\n</ResList>'
}

function patchListXml(): string {
  return `<?xml version="1.0" ?>\n<PatchList>\n` +
    `<Patch oldfile="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.1" newfile="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.2" patch="cccccccccccccccccccccccccccccccc.3"/>\n` +
    `</PatchList>`
}

function releaseXml(version: string, listHash: string, diffHash: string, pre?: {
  branch: string
  version: string
}): string {
  return `<?xml version="1.0" ?>\n<config>\n` +
    `<AppVersion>0.0</AppVersion>\n<ResVersion>${version}</ResVersion>\n<ResSize>123456</ResSize>\n` +
    `<Tag>baseTag</Tag>\n` +
    (pre ? `<PreReleaseStatus>start</PreReleaseStatus>\n<PreReleaseBranch>${pre.branch}</PreReleaseBranch>\n` +
      `<PreReleaseVersion>${pre.version}</PreReleaseVersion>\n` : '') +
    `<Extra><listHash>${listHash}</listHash><diffHash>${diffHash}</diffHash></Extra>\n</config>`
}

function patcherJson(): string {
  return JSON.stringify({
    appVersion: '0.0',
    minVersion: '0.0',
    gameResUrl: ['https://yhcdn1.wmupd.com/clientRes'],
    branchName: 'PC_150',
    appId: '1289'
  })
}

interface Fixture {
  root: string
  manifestXml: string
  releaseXml: string
  target: Buffer
  preManifestXml?: string
  preTarget?: Buffer
  urls: Map<string, Buffer>
}

async function makeGame(root: string, version = '1.5.13'): Promise<string> {
  const exeDir = join(root, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64')
  await fs.mkdir(exeDir, { recursive: true })
  await fs.writeFile(join(exeDir, 'HTGame.exe'), Buffer.alloc(64, 1))
  const sdk = join(root, 'NTELauncher', 'UserData', 'Patcher', 'PatcherSDK')
  await fs.mkdir(sdk, { recursive: true })
  const config = `<?xml version="1.0" ?>\n<config>\n<ResVersion>${version}</ResVersion>\n` +
    `<LocalBranch>PC_150</LocalBranch>\n<ResSize>1</ResSize>\n<Tag>baseTag</Tag>\n` +
    `<Extra><listHash>${md5('x')}</listHash><diffHash>${md5('y')}</diffHash></Extra>\n</config>`
  await fs.writeFile(join(sdk, 'config.xml'), config)
  const launcherConfig = join(root, 'NTELauncher', 'Config', 'Config.ini')
  await fs.mkdir(dirname(launcherConfig), { recursive: true })
  await fs.writeFile(launcherConfig, '[Launcher]\nPublishName=publish_ob\nSerialNumber=10001\n')
  return sdk
}

function patcherZip(): Buffer {
  return zipStore([{ name: 'PatcherConfig.json', data: Buffer.from(patcherJson(), 'utf8') }])
}

function addBaseUrls(urls: Map<string, Buffer>, targetVersion: string): {
  listZip: Buffer
  diffHash: string
  listHash: string
  release: string
  manifestXml: string
  targetData: Buffer
} {
  const targetData = Buffer.from('new game content for NTE update', 'utf8')
  const manifestXml = resListXml(targetVersion, [{
    path: 'Client/WindowsNoEditor/HT/Content/Test/new.bin',
    data: targetData
  }])
  const diffXml = patchListXml()
  const listHash = md5(Buffer.from(manifestXml, 'utf8'))
  const diffHash = md5(Buffer.from(diffXml, 'utf8'))
  const release = releaseXml(targetVersion, listHash, diffHash)
  const listZip = zipStore([
    { name: 'ResList.bin', data: encodeNteResList(manifestXml, '1289') },
    { name: 'lastdiff.bin', data: encodeNteResList(diffXml, '1289') }
  ])
  urls.set(
    `https://yhcdn1.wmupd.com/clientRes/PC_150/Version/Windows/version/${targetVersion}/ResList.bin.zip`,
    listZip
  )
  urls.set('https://yhcdn1.wmupd.com/clientRes/PC_150/Version/Windows/config.xml', Buffer.from(release, 'utf8'))
  return { listZip, diffHash, listHash, release, manifestXml, targetData }
}

async function fixture(options: { pre?: boolean } = {}): Promise<Fixture> {
  const root = await tempDir()
  await makeGame(root)
  const urls = new Map<string, Buffer>()
  urls.set('https://yhcdn1.wmupd.com/hd/publish_ob/launcher/Version.ini', Buffer.from(
    '[VERSION]\nVersion=1.0.7.1102\nFileListURL=https://yhcdn1.wmupd.com/hd/publish_ob/launcher/1.0.7.1102_1/AllFiles.xml\n\n[UPDATEINFO]\n',
    'utf8'
  ))
  const patcher = Buffer.from(patcherJson(), 'utf8')
  const allFiles = `<?xml version="1.0" encoding="UTF-8"?>\n<All_Files>\n` +
    `<File Checksum="${md5(patcher)}" Path="/ResFilesM/1289/PatcherConfig/PatcherConfig.json" Size="${patcher.length}" ZipChecksum="${md5(patcherZip())}" ZipSize="${patcherZip().length}" />\n` +
    `</All_Files>`
  urls.set(
    'https://yhcdn1.wmupd.com/hd/publish_ob/launcher/1.0.7.1102_1/AllFiles.xml',
    Buffer.from(allFiles, 'utf8')
  )
  urls.set(
    'https://yhcdn1.wmupd.com/hd/publish_ob/launcher/1.0.7.1102_1/ResFilesM/1289/PatcherConfig/PatcherConfig.json.zip',
    patcherZip()
  )
  const base = addBaseUrls(urls, '1.5.14')
  let preManifestXml: string | undefined
  let preTarget: Buffer | undefined
  if (options.pre) {
    const preVersion = '1.6.0'
    const preData = Buffer.from('preload content', 'utf8')
    const preManifest = resListXml(preVersion, [{
      path: 'Client/WindowsNoEditor/HT/Content/Test/pre.bin',
      data: preData
    }])
    preManifestXml = preManifest
    preTarget = preData
    const preDiff = patchListXml()
    const preListHash = md5(Buffer.from(preManifest, 'utf8'))
    const preDiffHash = md5(Buffer.from(preDiff, 'utf8'))
    urls.set('https://yhcdn1.wmupd.com/clientRes/PC_160/Version/Windows/config.xml', Buffer.from(
      releaseXml(preVersion, preListHash, preDiffHash),
      'utf8'
    ))
    urls.set(
      `https://yhcdn1.wmupd.com/clientRes/PC_160/Version/Windows/version/${preVersion}/ResList.bin.zip`,
      zipStore([
        { name: 'ResList.bin', data: encodeNteResList(preManifest, '1289') },
        { name: 'lastdiff.bin', data: encodeNteResList(preDiff, '1289') }
      ])
    )
    urls.set('https://yhcdn1.wmupd.com/clientRes/PC_150/Version/Windows/config.xml', Buffer.from(
      releaseXml('1.5.14', base.listHash, base.diffHash, { branch: 'PC_160', version: preVersion }),
      'utf8'
    ))
  }
  return {
    root,
    manifestXml: base.manifestXml,
    releaseXml: urls.get('https://yhcdn1.wmupd.com/clientRes/PC_150/Version/Windows/config.xml')!.toString('utf8'),
    target: base.targetData,
    preManifestXml,
    preTarget,
    urls
  }
}

interface DiffFixtureFile {
  path: string
  oldData: Buffer
  targetData: Buffer
  patchData: Buffer
}

interface DiffFixture {
  root: string
  files: DiffFixtureFile[]
  urls: Map<string, Buffer>
  listHash: string
  diffHash: string
  switchToFormal: () => void
}

/**
 * Current installation 1.5.13 -> advertised pre-download 1.6.0 backed by an
 * authenticated lastdiff edge for every changed file. The same 1.6.0 manifest
 * later becomes the formal release, so a completed preload can be applied
 * without downloading a second time.
 */
async function diffFixture(fileCount = 1, options: { invalidPatch?: boolean } = {}): Promise<DiffFixture> {
  const root = await tempDir()
  await makeGame(root, '1.5.13')
  const files: DiffFixtureFile[] = []
  for (let index = 0; index < fileCount; index++) {
    const path = `Client/WindowsNoEditor/HT/Content/Test/diff-${index}.bin`
    const seed = 17 + index * 23
    const oldData = Buffer.from(Array.from({ length: 480 + index * 64 }, (_, position) => (position * seed + 3) % 256))
    const tail = Buffer.from(`official authenticated tail ${index} `.repeat(7), 'utf8')
    const targetData = Buffer.concat([oldData, tail])
    const patchData = options.invalidPatch
      // Its official md5/size are still authenticated by lastdiff, but hpatchz
      // will reject the payload. The executor must then use the full target.
      ? Buffer.from(`not a valid HDIFF13 payload ${index} `.repeat(5), 'utf8')
      : makeHdiff(oldData, tail)
    files.push({ path, oldData, targetData, patchData })
    if (!options.invalidPatch) {
      hdiffProcess.fixtures.set(`${md5(patchData)}.${patchData.length}`, {
        sourceMd5: md5(oldData),
        sourceSize: oldData.length,
        target: targetData
      })
    }
    const live = join(root, ...path.split('/'))
    await fs.mkdir(dirname(live), { recursive: true })
    await fs.writeFile(live, oldData)
  }

  const localManifest = resListXml('1.5.13', files.map((file) => ({ path: file.path, data: file.oldData })))
  await fs.writeFile(
    join(root, ...NTE_SDK_DIR.split('/'), 'ResList.xml'),
    encodeNteResList(localManifest, '1289')
  )
  const targetManifest = resListXml('1.6.0', files.map((file) => ({ path: file.path, data: file.targetData })))
  const patchXml = `<?xml version="1.0" ?>\n<PatchList>\n` +
    files.map((file) =>
      `<Patch oldfile="${md5(file.oldData)}.${file.oldData.length}" ` +
      `newfile="${md5(file.targetData)}.${file.targetData.length}" ` +
      `patch="${md5(file.patchData)}.${file.patchData.length}" v="cce879"/>`
    ).join('\n') + '\n</PatchList>'
  const listHash = md5(Buffer.from(targetManifest, 'utf8'))
  const diffHash = md5(Buffer.from(patchXml, 'utf8'))
  const listZip = zipStore([
    { name: 'ResList.bin', data: encodeNteResList(targetManifest, '1289') },
    { name: 'lastdiff.bin', data: encodeNteResList(patchXml, '1289') }
  ])

  const urls = new Map<string, Buffer>()
  urls.set('https://yhcdn1.wmupd.com/hd/publish_ob/launcher/Version.ini', Buffer.from(
    '[VERSION]\nVersion=1.0.7.1102\nFileListURL=https://yhcdn1.wmupd.com/hd/publish_ob/launcher/1.0.7.1102_1/AllFiles.xml\n\n[UPDATEINFO]\n',
    'utf8'
  ))
  const patcher = Buffer.from(patcherJson(), 'utf8')
  const allFiles = `<?xml version="1.0" encoding="UTF-8"?>\n<All_Files>\n` +
    `<File Checksum="${md5(patcher)}" Path="/ResFilesM/1289/PatcherConfig/PatcherConfig.json" Size="${patcher.length}" ZipChecksum="${md5(patcherZip())}" ZipSize="${patcherZip().length}" />\n` +
    `</All_Files>`
  urls.set('https://yhcdn1.wmupd.com/hd/publish_ob/launcher/1.0.7.1102_1/AllFiles.xml', Buffer.from(allFiles, 'utf8'))
  urls.set(
    'https://yhcdn1.wmupd.com/hd/publish_ob/launcher/1.0.7.1102_1/ResFilesM/1289/PatcherConfig/PatcherConfig.json.zip',
    patcherZip()
  )
  urls.set('https://yhcdn1.wmupd.com/clientRes/PC_150/Version/Windows/config.xml', Buffer.from(
    releaseXml('1.5.13', md5('base-list'), md5('base-diff'), { branch: 'PC_160', version: '1.6.0' }),
    'utf8'
  ))
  urls.set('https://yhcdn1.wmupd.com/clientRes/PC_160/Version/Windows/config.xml', Buffer.from(
    releaseXml('1.6.0', listHash, diffHash),
    'utf8'
  ))
  urls.set(
    'https://yhcdn1.wmupd.com/clientRes/PC_160/Version/Windows/version/1.6.0/ResList.bin.zip',
    listZip
  )
  urls.set(
    'https://yhcdn1.wmupd.com/clientRes/PC_150/Version/Windows/version/1.6.0/ResList.bin.zip',
    listZip
  )
  for (const file of files) {
    transferNetwork.entries.set(md5(file.patchData), file.patchData)
    transferNetwork.entries.set(md5(file.targetData), file.targetData)
  }
  return {
    root,
    files,
    urls,
    listHash,
    diffHash,
    switchToFormal: () => {
      urls.set('https://yhcdn1.wmupd.com/clientRes/PC_150/Version/Windows/config.xml', Buffer.from(
        releaseXml('1.6.0', listHash, diffHash),
        'utf8'
      ))
    }
  }
}

function stubFetch(urls: Map<string, Buffer>): void {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const body = urls.get(url)
    if (!body) return new Response('not found', { status: 404 })
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(body.length)
      }
    })
  }))
}

function updateContext(
  directory: string,
  mode: 'update' | 'preDownload',
  progress: Partial<UpdateStatus>[] = [],
  signal = new AbortController().signal
): NativeGameUpdateContext {
  return {
    directory,
    userData: join(directory, 'user'),
    mode,
    signal,
    onProgress: (status) => progress.push(status),
    entry: { addonId: 'nte' } as unknown as AppEntry
  }
}

/** Place verified target bytes in the content cache so no resource host is needed. */
async function seedTargetCache(root: string, manifestXml: string, version: string, data: Buffer): Promise<NteFileEntry> {
  const entry = parseNteResList(manifestXml, version).files[0]
  const cache = nteCachePath(root, entry.md5, entry.size)
  await fs.mkdir(dirname(cache), { recursive: true })
  await fs.writeFile(cache, data)
  return entry
}

function assertCheckingMonotonic(progress: Partial<UpdateStatus>[]): void {
  const checking = progress.filter((status) => status.phase === 'checking')
  expect(checking.length).toBeGreaterThan(0)
  expect(checking[0].progress).toBe(0)
  expect(checking.at(-1)?.progress).toBe(1)
  for (let index = 1; index < checking.length; index++) {
    expect(checking[index].progress ?? 0).toBeGreaterThanOrEqual(checking[index - 1].progress ?? 0)
  }
  expect(progress.some((status) => status.phase === 'downloading')).toBe(true)
}

function assertDownloadingMonotonic(progress: Partial<UpdateStatus>[]): void {
  const downloading = progress.filter((status) => status.phase === 'downloading')
  for (let index = 1; index < downloading.length; index++) {
    expect(downloading[index].progress ?? 0).toBeGreaterThanOrEqual(downloading[index - 1].progress ?? 0)
  }
}

describe('NTE protocol validation', () => {
  it('parses official-style manifests and rejects traversal/duplicate/unknown nodes', () => {
    const manifest = parseNteResList(resListXml('1.5.13', [{
      path: 'Client/Game/file.bin', data: Buffer.from('abc')
    }]), '1.5.13')
    expect(manifest.files).toHaveLength(1)
    expect(manifest.files[0].md5).toBe(md5('abc'))
    expect(() => parseNteResList(
      resListXml('1.5.13', [{ path: '../escape.bin', data: Buffer.from('x') }]), '1.5.13'
    )).toThrow()
    expect(() => parseNteResList(
      resListXml('1.5.13', [
        { path: 'Client/a.bin', data: Buffer.from('a') },
        { path: 'client/A.BIN', data: Buffer.from('b') }
      ]), '1.5.13'
    )).toThrow()
    expect(() => parseNteResList(
      '<ResList version="1.5.13"><Unknown/></ResList>', '1.5.13'
    )).toThrow()
    expect(() => parseNteResList(
      '<ResList version="1.5.13"><Res filename="Client/a.bin" filesize="3" md5="' + md5('abc') +
      '"><Block index="0" start="1" size="2" md5="' + md5('bc') + '"/></Res></ResList>', '1.5.13'
    )).toThrow()
  })

  it('authenticates decoded ResList XML and rejects a bad hash', () => {
    const xml = resListXml('1.5.13', [{ path: 'Client/a.bin', data: Buffer.from('abc') }])
    const encoded = encodeNteResList(xml, '1289')
    expect(decodeNteResList(encoded, '1289', md5(Buffer.from(xml))).toString('utf8')).toBe(xml)
    expect(() => decodeNteResList(encoded, '1289', md5('wrong'))).toThrow()
  })

  it('only advertises a newer pre-release and validates branch/appId', () => {
    const hash = md5('x')
    const base = parseNteReleaseConfig(releaseXml('1.5.13', hash, hash, { branch: 'PC_160', version: '1.6.0' }))
    expect(base.preDownload).toEqual({ branch: 'PC_160', version: '1.6.0' })
    const older = parseNteReleaseConfig(releaseXml('1.5.13', hash, hash, { branch: 'PC_160', version: '1.5.12' }))
    expect(older.preDownload).toBeNull()
    expect(() => parseNtePatcherConfig(JSON.stringify({
      appId: '3000001', branchName: 'PC_150', gameResUrl: ['https://yhcdn1.wmupd.com/clientRes']
    }), md5(JSON.stringify({
      appId: '3000001', branchName: 'PC_150', gameResUrl: ['https://yhcdn1.wmupd.com/clientRes']
    })))).toThrow()
  })

  it('rejects DTDs/entities and malformed ZIP entries', () => {
    expect(() => parseXml('<!DOCTYPE x [<!ENTITY y "z">]><x>&y;</x>')).toThrow()
    const good = zipStore([{ name: 'a.txt', data: Buffer.from('abc') }])
    expect(readZipEntries(good).get('a.txt')?.toString()).toBe('abc')
    const bad = Buffer.from(good)
    bad[bad.indexOf(Buffer.from('abc'))] = 0
    expect(() => readZipEntries(bad)).toThrow()
  })
})

describe('NTE update check', () => {
  it('reads current/latest versions and estimates changed bytes without hashing', async () => {
    const data = await fixture()
    stubFetch(data.urls)
    const info = await getNteUpdateInfo(data.root, new AbortController().signal)
    expect(info.game).toBe('nte')
    expect(info.supported).toBe(true)
    expect(info.currentVersion).toBe('1.5.13')
    expect(info.latestVersion).toBe('1.5.14')
    expect(info.hasUpdate).toBe(true)
    expect(info.mainSizeBytes).toBe(data.target.length)
    expect(info.message).toContain('1.5.14')
  })

  it('advertises and sizes a newer pre-release only', async () => {
    const data = await fixture({ pre: true })
    stubFetch(data.urls)
    const info = await getNteUpdateInfo(data.root, new AbortController().signal)
    expect(info.preDownloadVersion).toBe('1.6.0')
    expect(info.preDownloadSizeBytes).toBe(Buffer.byteLength('preload content'))
  })

  it('reports an unrecognized directory without writing', async () => {
    const root = await tempDir()
    const info = await getNteUpdateInfo(root, new AbortController().signal)
    expect(info.supported).toBe(false)
    expect(info.message).toContain('HTGame.exe')
  })
})

describe('NTE update and pre-download execution', () => {
  it('runs an ordinary update from verified cache content and keeps checking progress monotonic', async () => {
    const data = await fixture()
    stubFetch(data.urls)
    const entry = await seedTargetCache(data.root, data.manifestXml, '1.5.14', data.target)
    // Leave no `.verified` marker: this is the old-cache path and must hash the
    // full-target cache rather than trust a previous record.
    await fs.rm(nteCachePath(data.root, entry.md5, entry.size) + '.verified', { force: true })
    transferNetwork.fail = true
    vi.spyOn(ProcessTree, 'snapshot').mockResolvedValue([])

    const progress: Partial<UpdateStatus>[] = []
    await runNteUpdate(updateContext(data.root, 'update', progress))

    expect(transferNetwork.calls).toEqual([])
    assertCheckingMonotonic(progress)
    const applying = progress.filter((item) => item.message === '正在应用更新…')
    expect(applying.at(-1)).toMatchObject({ phase: 'extracting', progress: 1 })
    expect(progress.at(-1)).toMatchObject({ phase: 'extracting', progress: 1, message: '更新完成' })
    expect(await fs.readFile(join(data.root, ...entry.path.split('/')))).toEqual(data.target)
    const config = await fs.readFile(join(data.root, ...NTE_SDK_DIR.split('/'), 'config.xml'), 'utf8')
    expect(config).toContain('<ResVersion>1.5.14</ResVersion>')
    expect(await readNteCommitJournal(data.root)).toBeNull()
  })

  it('fills the cache for a pre-download without publishing game files', async () => {
    const data = await fixture({ pre: true })
    stubFetch(data.urls)
    expect(data.preManifestXml).toBeTruthy()
    expect(data.preTarget).toBeTruthy()
    const entry = await seedTargetCache(data.root, data.preManifestXml!, '1.6.0', data.preTarget!)
    await fs.rm(nteCachePath(data.root, entry.md5, entry.size) + '.verified', { force: true })
    transferNetwork.fail = true
    vi.spyOn(ProcessTree, 'snapshot').mockResolvedValue([])

    const progress: Partial<UpdateStatus>[] = []
    await runNteUpdate(updateContext(data.root, 'preDownload', progress))

    expect(transferNetwork.calls).toEqual([])
    assertCheckingMonotonic(progress)
    const state = await loadNteState(data.root)
    expect(state.state.predownload?.version).toBe('1.6.0')
    expect(await fs.readFile(nteCachePath(data.root, entry.md5, entry.size))).toEqual(data.preTarget)
    await expect(fs.stat(join(data.root, ...entry.path.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readNteCommitJournal(data.root)).toBeNull()
  })
})

describe('NTE diff-backed preload and formal reuse', () => {
  it('preloads the authenticated patch, writes no live file, then applies it formally without network', async () => {
    const data = await diffFixture()
    stubFetch(data.urls)
    vi.spyOn(ProcessTree, 'snapshot').mockResolvedValue([])
    const file = data.files[0]
    const live = join(data.root, ...file.path.split('/'))
    const before = await fs.stat(live)

    const preProgress: Partial<UpdateStatus>[] = []
    await runNteUpdate(updateContext(data.root, 'preDownload', preProgress))

    expect(transferNetwork.calls).toEqual([md5(file.patchData)])
    expect(await fs.readFile(live)).toEqual(file.oldData)
    expect((await fs.stat(live)).mtimeMs).toBe(before.mtimeMs)
    expect(await readNteCommitJournal(data.root)).toBeNull()
    const state = await loadNteState(data.root)
    expect(state.state.predownload?.version).toBe('1.6.0')
    const patchCache = nteCachePath(data.root, md5(file.patchData), file.patchData.length)
    expect(await fs.readFile(patchCache)).toEqual(file.patchData)
    const targetCache = nteCachePath(data.root, md5(file.targetData), file.targetData.length)
    await expect(fs.stat(targetCache)).rejects.toMatchObject({ code: 'ENOENT' })

    const detail = await getNteUpdateInfo(data.root, new AbortController().signal, {
      detail: true,
      fresh: true
    })
    expect(detail.preDownloadFinished).toBe(true)
    expect(detail.preDownloadRemainingBytes).toBe(0)

    data.switchToFormal()
    stubFetch(data.urls)
    const formalDetail = await getNteUpdateInfo(data.root, new AbortController().signal, {
      detail: true,
      fresh: true
    })
    expect(formalDetail.mainSizeBytes).toBe(file.targetData.length)
    expect(formalDetail.mainRemainingBytes).toBe(0)
    transferNetwork.calls.length = 0
    transferNetwork.fail = true
    const updateProgress: Partial<UpdateStatus>[] = []
    await runNteUpdate(updateContext(data.root, 'update', updateProgress))

    expect(transferNetwork.calls).toEqual([])
    assertDownloadingMonotonic(updateProgress)
    expect(await fs.readFile(live)).toEqual(file.targetData)
    expect(await readNteCommitJournal(data.root)).toBeNull()
    const config = await fs.readFile(join(data.root, ...NTE_SDK_DIR.split('/'), 'config.xml'), 'utf8')
    expect(config).toContain('<ResVersion>1.6.0</ResVersion>')
    expect((await loadNteState(data.root)).state.predownload).toBeNull()
    // The final status keeps the actual transfer counters (zero new bytes for a
    // fully preloaded patch) instead of claiming the whole target was downloaded.
    const finalStatus = updateProgress.at(-1)
    expect(finalStatus?.phase).toBe('extracting')
    expect(finalStatus?.progress).toBe(1)
    expect(finalStatus?.downloadedBytes).toBe(0)
    expect(finalStatus?.totalBytes).toBe(0)
  })

  it('prefers an intact full-target cache over fetching a missing preload patch', async () => {
    const data = await diffFixture()
    stubFetch(data.urls)
    vi.spyOn(ProcessTree, 'snapshot').mockResolvedValue([])
    const file = data.files[0]
    const targetCache = nteCachePath(data.root, md5(file.targetData), file.targetData.length)
    await fs.mkdir(dirname(targetCache), { recursive: true })
    await fs.writeFile(targetCache, file.targetData)
    const cachedStat = await fs.stat(targetCache)
    await fs.writeFile(targetCache + '.verified', JSON.stringify({
      schema: 1,
      md5: md5(file.targetData),
      size: file.targetData.length,
      mtimeMs: cachedStat.mtimeMs,
      ctimeMs: cachedStat.ctimeMs,
      ino: String(cachedStat.ino)
    }))

    transferNetwork.calls.length = 0
    transferNetwork.fail = true
    await runNteUpdate(updateContext(data.root, 'preDownload'))

    // The complete target is authoritative: no patch transfer was attempted.
    expect(transferNetwork.calls).toEqual([])
    expect((await loadNteState(data.root)).state.predownload?.version).toBe('1.6.0')
    const detail = await getNteUpdateInfo(data.root, new AbortController().signal, {
      detail: true,
      fresh: true
    })
    expect(detail.preDownloadFinished).toBe(true)
    expect(detail.preDownloadRemainingBytes).toBe(0)

    data.switchToFormal()
    stubFetch(data.urls)
    transferNetwork.calls.length = 0
    await runNteUpdate(updateContext(data.root, 'update'))
    expect(transferNetwork.calls).toEqual([])
    expect(await fs.readFile(join(data.root, ...file.path.split('/')))).toEqual(file.targetData)
  })

  it('does not treat a corrupt same-size cache or a stale marker as ready in detailed checks', async () => {
    const data = await fixture({ pre: true })
    stubFetch(data.urls)
    const entry = await seedTargetCache(data.root, data.preManifestXml!, '1.6.0', data.preTarget!)
    const cache = nteCachePath(data.root, entry.md5, entry.size)
    await fs.writeFile(cache, Buffer.alloc(entry.size, 0x5a))
    const stat = await fs.stat(cache)
    // A structurally valid marker that no longer matches the bytes must not
    // authorize readiness; the detailed check hashes and stays read-only.
    const marker = JSON.stringify({
      schema: 1,
      md5: entry.md5,
      size: entry.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      ino: String(stat.ino)
    })
    await fs.writeFile(cache + '.verified', marker)
    const corrupt = await fs.readFile(cache)

    const detail = await getNteUpdateInfo(data.root, new AbortController().signal, {
      detail: true,
      fresh: true
    })

    expect(detail.preDownloadFinished).toBe(false)
    expect(detail.preDownloadRemainingBytes ?? 0).toBeGreaterThan(0)
    expect(await fs.readFile(cache)).toEqual(corrupt)
    expect(await fs.readFile(cache + '.verified', 'utf8')).toBe(marker)
  })

  it('derives predownload completeness from artifacts, not from a stale completion record', async () => {
    const data = await diffFixture()
    stubFetch(data.urls)
    vi.spyOn(ProcessTree, 'snapshot').mockResolvedValue([])
    await runNteUpdate(updateContext(data.root, 'preDownload'))
    const file = data.files[0]
    const patchCache = nteCachePath(data.root, md5(file.patchData), file.patchData.length)
    await fs.rm(patchCache, { force: true })
    await fs.rm(patchCache + '.verified', { force: true })

    const detail = await getNteUpdateInfo(data.root, new AbortController().signal, {
      detail: true,
      fresh: true
    })
    expect(detail.preDownloadFinished).toBe(false)
    expect(detail.preDownloadRemainingBytes).toBe(file.patchData.length)
    expect(detail.message).toContain('重新预下载')
  })

  it('cancels a pre-download without publishing a target or a completion record', async () => {
    const data = await diffFixture()
    stubFetch(data.urls)
    const controller = new AbortController()
    const live = join(data.root, ...data.files[0].path.split('/'))
    const progress: Partial<UpdateStatus>[] = []
    const context = updateContext(data.root, 'preDownload', progress, controller.signal)
    context.onProgress = (status) => {
      progress.push(status)
      if (!controller.signal.aborted && (status.downloadedBytes ?? 0) > 0) controller.abort()
    }
    await expect(runNteUpdate(context)).rejects.toThrow()
    // Abort as soon as the first real transfer has been accounted for; the
    // cache may remain, but no live file or "finished" record may be written.
    expect(controller.signal.aborted).toBe(true)
    expect(await fs.readFile(live)).toEqual(data.files[0].oldData)
    expect((await loadNteState(data.root)).state.predownload).toBeNull()
    expect(await readNteCommitJournal(data.root)).toBeNull()
  })

  it('falls back to the full target when the installed delta source is no longer authentic', async () => {
    const data = await diffFixture()
    stubFetch(data.urls)
    vi.spyOn(ProcessTree, 'snapshot').mockResolvedValue([])
    const file = data.files[0]
    const live = join(data.root, ...file.path.split('/'))
    await runNteUpdate(updateContext(data.root, 'preDownload'))

    // Same size and official manifest record, different bytes: planning can
    // select the route, but the executor must verify the source before applying.
    await fs.writeFile(live, Buffer.alloc(file.oldData.length, 0xaa))
    data.switchToFormal()
    stubFetch(data.urls)
    transferNetwork.calls.length = 0
    transferNetwork.fail = false

    await runNteUpdate(updateContext(data.root, 'update'))

    expect(transferNetwork.calls).toEqual([md5(file.targetData)])
    expect(await fs.readFile(live)).toEqual(file.targetData)
    expect(await readNteCommitJournal(data.root)).toBeNull()
  })

  it('falls back to the full target when the authenticated delta payload is unusable', async () => {
    const data = await diffFixture(1, { invalidPatch: true })
    stubFetch(data.urls)
    vi.spyOn(ProcessTree, 'snapshot').mockResolvedValue([])
    const file = data.files[0]
    const live = join(data.root, ...file.path.split('/'))
    await runNteUpdate(updateContext(data.root, 'preDownload'))
    expect(await fs.readFile(live)).toEqual(file.oldData)

    data.switchToFormal()
    stubFetch(data.urls)
    transferNetwork.calls.length = 0
    transferNetwork.fail = false
    await runNteUpdate(updateContext(data.root, 'update'))

    expect(transferNetwork.calls).toEqual([md5(file.targetData)])
    expect(await fs.readFile(live)).toEqual(file.targetData)
    expect(await readNteCommitJournal(data.root)).toBeNull()
  })

  it('resumes from a cache artifact left by an earlier process and reuses it formally', async () => {
    const data = await diffFixture(2)
    const first = data.files[0]
    const second = data.files[1]
    const firstCache = nteCachePath(data.root, md5(first.patchData), first.patchData.length)
    await fs.mkdir(dirname(firstCache), { recursive: true })
    await fs.writeFile(firstCache, first.patchData)
    transferNetwork.calls.length = 0
    stubFetch(data.urls)
    vi.spyOn(ProcessTree, 'snapshot').mockResolvedValue([])

    await runNteUpdate(updateContext(data.root, 'preDownload'))
    expect(transferNetwork.calls).toEqual([md5(second.patchData)])
    expect((await loadNteState(data.root)).state.predownload?.version).toBe('1.6.0')

    data.switchToFormal()
    stubFetch(data.urls)
    transferNetwork.calls.length = 0
    transferNetwork.fail = true
    await runNteUpdate(updateContext(data.root, 'update'))
    expect(transferNetwork.calls).toEqual([])
    for (const file of data.files) {
      expect(await fs.readFile(join(data.root, ...file.path.split('/')))).toEqual(file.targetData)
    }
    expect(await readNteCommitJournal(data.root)).toBeNull()
  })
})

describe('NTE atomic commit and recovery', () => {
  async function commitFixture(): Promise<{
    root: string
    target: NteTarget
    entry: NteFileEntry
    data: Buffer
  }> {
    const root = await tempDir()
    await makeGame(root)
    const data = Buffer.from('installed by the test update', 'utf8')
    const path = 'Client/WindowsNoEditor/HT/Content/Test/updated.bin'
    const manifestXml = resListXml('1.5.14', [{ path, data }])
    const diffXml = patchListXml()
    const listHash = md5(Buffer.from(manifestXml, 'utf8'))
    const diffHash = md5(Buffer.from(diffXml, 'utf8'))
    const release = releaseXml('1.5.14', listHash, diffHash)
    const manifest = parseNteResList(manifestXml, '1.5.14')
    const entry = manifest.files[0]
    const target: NteTarget = {
      branch: 'PC_150',
      version: '1.5.14',
      listHash,
      diffHash,
      releaseXml: release,
      manifestXml,
      resourceRoots: ['https://yhcdn1.wmupd.com/clientRes'],
      manifest
    }
    await fs.mkdir(dirname(nteCachePath(root, entry.md5, entry.size)), { recursive: true })
    await fs.writeFile(nteCachePath(root, entry.md5, entry.size), data)
    return { root, target, entry, data }
  }

  it('verifies cache, applies files, then writes official state and removes the journal', async () => {
    const { root, target, entry, data } = await commitFixture()
    const journal = await createNteCommit(root, target, [entry], new AbortController().signal)
    await finishNteCommit(journal, new AbortController().signal, { fresh: true })
    expect(await fs.readFile(join(root, ...entry.path.split('/')))).toEqual(data)
    expect(await readNteCommitJournal(root)).toBeNull()
    const config = await fs.readFile(
      join(root, 'NTELauncher', 'UserData', 'Patcher', 'PatcherSDK', 'config.xml'), 'utf8'
    )
    expect(parseXml(config).children.find((child) => child.name === 'ResVersion')?.text).toBe('1.5.14')
    expect(config).toContain('<RemoteContent>')
    const local = await fs.readFile(
      join(root, 'NTELauncher', 'UserData', 'Patcher', 'PatcherSDK', 'ResList.xml')
    )
    const localManifest = parseNteResList(
      decodeNteResListUnverified(local, '1289').toString('utf8'),
      '1.5.14'
    )
    expect(localManifest.byPath.get(entry.path.toLowerCase())?.md5).toBe(entry.md5)
  })

  it('resumes a crash between rename and checkpoint using the verified destination', async () => {
    const { root, target, entry, data } = await commitFixture()
    const journal = await createNteCommit(root, target, [entry], new AbortController().signal)
    const cache = nteCachePath(root, entry.md5, entry.size)
    const dest = join(root, ...entry.path.split('/'))
    await fs.mkdir(dirname(dest), { recursive: true })
    await fs.rename(cache, dest)
    await finishNteCommit(journal, new AbortController().signal, { fresh: false })
    expect(await fs.readFile(dest)).toEqual(data)
    expect(await readNteCommitJournal(root)).toBeNull()
  })

  it('refuses a tampered cache file before any game write', async () => {
    const { root, target, entry } = await commitFixture()
    const cache = nteCachePath(root, entry.md5, entry.size)
    await fs.writeFile(cache, Buffer.from('tampered', 'utf8'))
    await expect(createNteCommit(root, target, [entry], new AbortController().signal)).rejects.toThrow()
    expect(await readNteCommitJournal(root)).toBeNull()
  })
})

describe('NTE range download', () => {
  async function rangeServer(data: Buffer, options: { interruptFirst?: boolean; wrongRange?: boolean } = {}): Promise<{
    url: string
    close: () => Promise<void>
    ranges: () => { start: number; end: number }[]
    releaseInterrupt: () => void
  }> {
    let requests = 0
    const ranges: { start: number; end: number }[] = []
    let releaseInterrupt!: () => void
    const interruptGate = new Promise<void>((resolve) => {
      releaseInterrupt = resolve
    })
    const server = createServer((request, response) => {
      response.on('error', () => undefined)
      requests++
      const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '')
      if (!match) {
        response.writeHead(200, { 'content-length': data.length })
        response.end(data)
        return
      }
      const start = Number(match[1])
      const end = Number(match[2])
      ranges.push({ start, end })
      if (options.wrongRange) {
        response.writeHead(206, {
          'content-range': `bytes ${start + 1}-${end}/${data.length}`,
          'content-length': end - start + 1
        })
        response.end(data.subarray(start, end + 1))
        return
      }
      response.writeHead(206, {
        'content-range': `bytes ${start}-${end}/${data.length}`,
        'content-length': end - start + 1
      })
      if (options.interruptFirst && requests === 1) {
        const interruptedEnd = start + Math.max(1, Math.floor((end - start + 1) / 2))
        // Keep the response open until the client reports a written prefix.
        // Destroying right after write() races the headers/first body bytes and
        // can leave no resumable .part, so the test releases this gate from its
        // progress callback only after real data has been written.
        response.write(data.subarray(start, interruptedEnd), () => {
          void interruptGate.then(() => {
            if (!response.destroyed) response.destroy()
          })
        })
        return
      }
      response.end(data.subarray(start, end + 1))
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    return {
      url: `http://127.0.0.1:${port}/data`,
      close: () => new Promise((resolve) => server.close(() => resolve())),
      ranges: () => ranges,
      releaseInterrupt: () => releaseInterrupt()
    }
  }

  it('resumes a partial range and verifies the final MD5', async () => {
    const data = Buffer.from(Array.from({ length: 4096 }, (_, index) => index % 251))
    const server = await rangeServer(data, { interruptFirst: true })
    const root = await tempDir()
    const dest = join(root, 'range.bin')
    const signal = new AbortController().signal
    let persisted = 0
    await expect(downloadNteRange(server.url, dest, 0, data.length, md5(data), {
      signal,
      timeoutMs: 2000,
      onProgress: (done) => {
        if (done > 0) {
          persisted = done
          server.releaseInterrupt()
        }
      }
    })).rejects.toThrow()
    expect(persisted).toBeGreaterThan(0)
    const partial = await fs.stat(dest + '.part')
    expect(partial.size).toBeGreaterThan(0)
    expect(server.ranges()).toEqual([{ start: 0, end: data.length - 1 }])
    await downloadNteRange(server.url, dest, 0, data.length, md5(data), { signal, timeoutMs: 2000 })
    // The second request must continue exactly after the persisted prefix and
    // the finished file must match the official MD5, not just the byte count.
    expect(server.ranges()).toEqual([
      { start: 0, end: data.length - 1 },
      { start: partial.size, end: data.length - 1 }
    ])
    const finished = await fs.readFile(dest)
    expect(md5(finished)).toBe(md5(data))
    expect(finished).toEqual(data)
  })

  it('validates Content-Range and refuses a mismatched response', async () => {
    const data = Buffer.from('0123456789abcdef')
    const server = await rangeServer(data, { wrongRange: true })
    const root = await tempDir()
    await expect(downloadNteRange(server.url, join(root, 'bad.bin'), 0, data.length, md5(data), {
      signal: new AbortController().signal,
      timeoutMs: 2000
    })).rejects.toThrow()
  })

  it('downloads a block-described resource and verifies every block', async () => {
    const data = Buffer.from(Array.from({ length: 4096 }, (_, index) => (index * 7) % 256))
    const server = await rangeServer(data)
    const root = await tempDir()
    const blocks: NteBlock[] = [
      { index: 0, start: 0, size: 1024, md5: md5(data.subarray(0, 1024)) },
      { index: 1, start: 1024, size: 1024, md5: md5(data.subarray(1024, 2048)) },
      { index: 2, start: 2048, size: 2048, md5: md5(data.subarray(2048, 4096)) }
    ]
    const entry: NteFileEntry = {
      path: 'Client/block.bin',
      size: data.length,
      md5: md5(data),
      source: { kind: 'resource', blocks }
    }
    const dest = join(root, 'block.bin')
    await downloadNteBlocks(server.url, dest, entry, blocks, {
      signal: new AbortController().signal,
      timeoutMs: 2000
    })
    expect(await fs.readFile(dest)).toEqual(data)
  })
})
