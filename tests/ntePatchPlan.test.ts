import { createHash } from 'node:crypto'
import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  NTE_APP_ID,
  encodeNteResList,
  fetchNteTarget,
  nteFileUrl,
  parseNtePatchList,
  type NteBlock,
  type NteContentIdentity,
  type NteFetcher,
  type NteFileEntry,
  type NtePatchRecord,
  type NteRelease
} from '../src/main/update/nteProtocol'
import {
  findNteDirectPreloadPatch,
  findNtePatchRoute,
  type NtePatchRouteLookup
} from '../src/main/update/ntePatchPlan'

// All graphs below are generated locally from synthetic identities. No official
// CDN, real manifest, game file or user data is read by these tests.

const md5 = (data: Buffer | string): string => createHash('md5').update(data).digest('hex')
const key = (identity: NteContentIdentity): string => identity.md5.toLowerCase() + '.' + identity.size
const id = (label: string, size: number): NteContentIdentity => ({ md5: md5(label), size })

function patchRecord(
  oldFile: NteContentIdentity,
  newFile: NteContentIdentity,
  patchSize: number,
  options: { patchMd5?: string; blocks?: NteBlock[]; tag?: string } = {}
): NtePatchRecord {
  const patchMd5 = options.patchMd5 ??
    md5(`patch:${oldFile.md5}:${oldFile.size}:${newFile.md5}:${newFile.size}:${patchSize}:${options.tag ?? ''}`)
  return {
    oldFile,
    newFile,
    patch: {
      path: `__nte_patch__/${patchMd5}.${patchSize}`,
      size: patchSize,
      md5: patchMd5,
      source: { kind: 'resource', blocks: options.blocks ?? [] }
    }
  }
}

function lookup(
  installed: NteContentIdentity[] = [],
  cached: NteContentIdentity[] = [],
  remainingBytes?: (patch: NteFileEntry) => number
): NtePatchRouteLookup {
  const installedKeys = new Set(installed.map(key))
  const cachedKeys = new Set(cached.map(key))
  return {
    source: (identity) => {
      const identityKey = key(identity)
      if (installedKeys.has(identityKey)) return 'installed'
      if (cachedKeys.has(identityKey)) return 'cached'
      return 'none'
    },
    ...(remainingBytes ? { remainingBytes } : {})
  }
}

function listHash(xml: string): string {
  return md5(xml)
}

function parseDiff(xml: string): NtePatchRecord[] {
  return parseNtePatchList(xml, listHash(xml))
}

function patchXml(
  oldFile: string,
  newFile: string,
  patch: string,
  blocks = '',
  root = 'Patch'
): string {
  return `<${root} oldfile="${oldFile}" newfile="${newFile}" patch="${patch}">${blocks}</${root}>`
}

function blockXml(start: number, size: number, md5Value = md5(`block:${start}:${size}`)): string {
  return `<Block start="${start}" size="${size}" md5="${md5Value}"/>`
}

const A = 'A'.repeat(32)
const B = 'b'.repeat(32)
const C = 'c'.repeat(32)
const P = 'D'.repeat(32)
const Q = 'e'.repeat(32)

describe('authenticated NTE lastdiff parsing', () => {
  it('parses Patch and Section/Patch edges with lowercased identities and signed blocks', () => {
    const xml = `<?xml version="1.0" ?>\n<PatchList>\n` +
      patchXml(`${A}.10`, `${B}.20`, `${P}.5`,
        blockXml(0, 2, md5('b0')) + blockXml(2, 3, md5('b1'))) +
      `\n<Section>\n` + patchXml(`${B}.20`, `${C}.30`, `${Q}.0`) + `\n</Section>\n</PatchList>`
    const records = parseDiff(xml)

    expect(records).toHaveLength(2)
    expect(records[0]).toMatchObject({
      oldFile: { md5: A.toLowerCase(), size: 10 },
      newFile: { md5: B, size: 20 },
      patch: {
        path: `__nte_patch__/${P.toLowerCase()}.5`,
        size: 5,
        md5: P.toLowerCase(),
        source: {
          kind: 'resource',
          blocks: [
            { index: 0, start: 0, size: 2, md5: md5('b0') },
            { index: 1, start: 2, size: 3, md5: md5('b1') }
          ]
        }
      }
    })
    expect(records[1]).toMatchObject({
      oldFile: { md5: B, size: 20 },
      newFile: { md5: C, size: 30 },
      patch: {
        path: `__nte_patch__/${Q}.0`,
        size: 0,
        md5: Q,
        source: { kind: 'resource', blocks: [] }
      }
    })
  })

  it('requires the expected diff hash before accepting even an empty list', () => {
    const empty = '<PatchList/>'
    expect(parseNtePatchList(empty, md5(empty))).toEqual([])
    expect(() => parseNtePatchList(empty, md5('other'))).toThrow(/校验失败/)
    expect(() => parseNtePatchList(empty, '')).toThrow(/校验失败/)
    expect(() => parseNtePatchList(empty, 'not-an-md5')).toThrow(/校验失败/)
  })

  it('accepts whole-file patch resources and preserves duplicate edges in document order', () => {
    const one = patchXml(`${A}.10`, `${B}.20`, `${P}.5`)
    const records = parseDiff(`<PatchList>${one}${one}</PatchList>`)
    expect(records).toHaveLength(2)
    expect(records[0].patch.source).toEqual({ kind: 'resource', blocks: [] })
    expect(records[1].patch).toEqual(records[0].patch)
  })

  it('accepts empty Section version markers from the current official list', () => {
    const one = patchXml(`${A}.10`, `${B}.20`, `${P}.5`)
    const records = parseDiff(
      `<PatchList>${one}<Section resversion="0.104.12"/><Section resversion="0.103.12"/></PatchList>`
    )
    expect(records).toHaveLength(1)
    expect(records[0].patch.md5).toBe(P.toLowerCase())
  })

  it('ignores official attributes it does not need and keeps sizes above 32 bits', () => {
    const records = parseDiff(
      `<PatchList>${patchXml(
        `${A}.14527198304`, `${B}.1616337442`, `${P}.7238729930`
      ).replace('<Patch ', '<Patch v="cce879" ')}</PatchList>`
    )
    expect(records[0]).toMatchObject({
      oldFile: { size: 14_527_198_304 },
      newFile: { size: 1_616_337_442 },
      patch: { size: 7_238_729_930 }
    })
  })

  it('rejects unknown top-level and nested nodes', () => {
    expect(() => parseDiff(`<PatchList><Unknown/></PatchList>`)).toThrow()
    expect(() => parseDiff(
      `<PatchList><Section>${patchXml(`${A}.1`, `${B}.2`, `${P}.1`)}<Section/></Section></PatchList>`
    )).toThrow()
    expect(() => parseDiff(
      `<PatchList>${patchXml(`${A}.1`, `${B}.2`, `${P}.1`, '<Extra/>')}</PatchList>`
    )).toThrow()
    expect(() => parseDiff(
      `<PatchList>${patchXml(`${A}.1`, `${B}.2`, `${P}.1`, `<Block start="0" size="1" md5="${md5('x')}"><Nested/></Block>`)}</PatchList>`
    )).toThrow()
  })

  it.each([
    ['missing oldfile', patchXml('', `${B}.20`, `${P}.5`).replace(' oldfile=""', '')],
    ['31-character md5', patchXml(`${'a'.repeat(31)}.10`, `${B}.20`, `${P}.5`)],
    ['negative size', patchXml(`${A}.-1`, `${B}.20`, `${P}.5`)],
    ['fractional size', patchXml(`${A}.1.5`, `${B}.20`, `${P}.5`)],
    ['unsafe size', patchXml(`${A}.9007199254740992`, `${B}.20`, `${P}.5`)],
    ['size beyond the manifest ceiling', patchXml(`${A}.8796093022209`, `${B}.20`, `${P}.5`)],
    ['missing patch attribute', patchXml(`${A}.10`, `${B}.20`, '')]
  ])('rejects an invalid identity: %s', (_label, edge) => {
    expect(() => parseDiff(`<PatchList>${edge}</PatchList>`)).toThrow()
  })

  it.each([
    ['start is not zero', 5, 1, 1],
    ['zero-sized block', 0, 0, 5],
    ['block exceeds the patch', 0, 6, 5],
    ['blocks are incomplete', 0, 2, 5]
  ])('rejects an invalid block map: %s', (_label, start, size, patchSize) => {
    const xml = `<PatchList>${patchXml(
      `${A}.10`, `${B}.20`, `${P}.${patchSize}`, blockXml(start, size)
    )}</PatchList>`
    expect(() => parseDiff(xml)).toThrow()
  })

  it('rejects a bad block checksum', () => {
    const xml = `<PatchList>${patchXml(
      `${A}.10`, `${B}.20`, `${P}.5`, blockXml(0, 5, 'not-a-checksum')
    )}</PatchList>`
    expect(() => parseDiff(xml)).toThrow()
  })

  it('rejects a non-PatchList root', () => {
    expect(() => parseDiff('<ResList/>')).toThrow(/根节点/)
  })

  it('downloads a patch record through the confirmed official Res endpoint', () => {
    const [record] = parseDiff(
      `<PatchList>${patchXml(`${A}.10`, `${B}.20`, `${P}.5`, blockXml(0, 5))}</PatchList>`
    )
    const patchMd5 = P.toLowerCase()
    expect(nteFileUrl('https://yhcdn1.wmupd.com/clientRes', 'PC_150', record.patch)).toBe(
      `https://yhcdn1.wmupd.com/clientRes/PC_150/Res/${patchMd5[0]}/${patchMd5}.5`
    )
  })
})

describe('fetchNteTarget attaches authenticated patches', () => {
  const manifestXml = `<ResList version="1.2.3"><Res filename="Client/a.bin" filesize="0" md5="${md5('')}"/></ResList>`

  function release(diffHash: string): NteRelease {
    return {
      appId: NTE_APP_ID,
      branch: 'PC_150',
      version: '1.2.3',
      resSize: 1,
      listHash: listHash(manifestXml),
      diffHash,
      releaseXml: '<config/>',
      resourceRoots: ['https://yhcdn1.wmupd.com/clientRes'],
      preDownload: null
    }
  }

  function archive(diffXml: string | null): Buffer {
    const entries: Record<string, Uint8Array> = {
      'ResList.bin': encodeNteResList(manifestXml, NTE_APP_ID)
    }
    if (diffXml !== null) entries['lastdiff.bin'] = encodeNteResList(diffXml, NTE_APP_ID)
    return Buffer.from(zipSync(entries, { level: 0 }))
  }

  it('parses the authenticated lastdiff.zip payload into NteTarget.patches', async () => {
    const diffXml = `<PatchList>${patchXml(`${A}.10`, `${B}.20`, `${P}.5`, blockXml(0, 5))}</PatchList>`
    const releaseInfo = release(listHash(diffXml))
    const expectedUrl = 'https://yhcdn1.wmupd.com/clientRes/PC_150/Version/Windows/version/1.2.3/ResList.bin.zip'
    let requested = ''
    const fetcher: NteFetcher = async (url) => {
      requested = url
      return archive(diffXml)
    }
    const target = await fetchNteTarget(
      releaseInfo, releaseInfo.branch, releaseInfo.version, releaseInfo.listHash, releaseInfo.diffHash,
      new AbortController().signal, fetcher
    )
    expect(requested).toBe(expectedUrl)
    expect(target.patches).toHaveLength(1)
    expect(target.patches?.[0]).toMatchObject({
      oldFile: { md5: A.toLowerCase(), size: 10 },
      newFile: { md5: B, size: 20 },
      patch: { size: 5, md5: P.toLowerCase(), source: { kind: 'resource' } }
    })
  })

  it('keeps an authenticated explicit empty list as an empty array', async () => {
    const diffXml = '<PatchList/>'
    const releaseInfo = release(listHash(diffXml))
    const target = await fetchNteTarget(
      releaseInfo, releaseInfo.branch, releaseInfo.version, releaseInfo.listHash, releaseInfo.diffHash,
      new AbortController().signal, async () => archive(diffXml)
    )
    expect(target.patches).toEqual([])
  })

  it('still rejects a manifest archive without lastdiff.bin instead of inventing an empty list', async () => {
    const releaseInfo = release(md5('<PatchList/>'))
    await expect(fetchNteTarget(
      releaseInfo, releaseInfo.branch, releaseInfo.version, releaseInfo.listHash, releaseInfo.diffHash,
      new AbortController().signal, async () => archive(null)
    )).rejects.toThrow(/lastdiff/)
  })
})

describe('NTE direct preload patch selection', () => {
  const target = id('direct-target', 100)
  const previous = id('direct-previous', 80)

  it('returns the first matching strictly-smaller patch in official order', () => {
    const equal = patchRecord(previous, target, 100)
    const smaller = patchRecord(previous, target, 20)
    const smallest = patchRecord(previous, target, 10)
    expect(findNteDirectPreloadPatch(target, previous, [equal, smaller, smallest])).toBe(smaller)
  })

  it('requires both identities to match and the patch to be strictly smaller', () => {
    const record = patchRecord(previous, target, 20)
    expect(findNteDirectPreloadPatch(target, { ...previous, size: 81 }, [record])).toBeNull()
    expect(findNteDirectPreloadPatch(target, { ...previous, md5: md5('other') }, [record])).toBeNull()
    expect(findNteDirectPreloadPatch(target, previous, [patchRecord(previous, target, 100)])).toBeNull()
    expect(findNteDirectPreloadPatch(target, previous, [patchRecord(previous, target, 101)])).toBeNull()
    expect(findNteDirectPreloadPatch(target, null, [record])).toBeNull()
    expect(findNteDirectPreloadPatch(target, undefined, [record])).toBeNull()
    expect(findNteDirectPreloadPatch(id('missing-target', 100), previous, [record])).toBeNull()
  })

  it('compares identities case-insensitively and allows zero-length patch resources', () => {
    const zeroSizeTarget = id('zero-target', 1)
    const zero = patchRecord(previous, zeroSizeTarget, 0)
    expect(findNteDirectPreloadPatch(
      { md5: zeroSizeTarget.md5.toUpperCase(), size: zeroSizeTarget.size },
      { md5: previous.md5.toUpperCase(), size: previous.size },
      [zero]
    )).toBe(zero)
    expect(findNteDirectPreloadPatch(id('zero-target-2', 0), previous, [patchRecord(previous, id('zero-target-2', 0), 0)]))
      .toBeNull()
  })
})

describe('NTE patch route planning', () => {
  it('finds a direct route and classifies an installed source', () => {
    const source = id('source', 10)
    const target = id('target', 20)
    const edge = patchRecord(source, target, 7)
    const calls: string[] = []
    const route = findNtePatchRoute(target, [edge], {
      source: (identity) => {
        calls.push(key(identity))
        return key(identity) === key(source) ? 'installed' : 'none'
      }
    })
    expect(route).toMatchObject({ source, sourceInCache: false, remainingBytes: 7 })
    expect(route?.steps).toEqual([edge])
    expect(calls).toEqual([key(target), key(source)])
  })

  it('returns a multi-hop route in application order and sums edge bytes', () => {
    const source = id('s', 10)
    const middle = id('a', 20)
    const target = id('t', 30)
    const first = patchRecord(source, middle, 4)
    const second = patchRecord(middle, target, 6)
    const route = findNtePatchRoute(target, [first, second], lookup([source]))
    expect(route?.steps).toEqual([first, second])
    expect(route?.source).toEqual(source)
    expect(route?.remainingBytes).toBe(10)
    expect(route?.sourceInCache).toBe(false)
  })

  it('uses a verified cached intermediate/target as the route source', () => {
    const installed = id('cached-installed', 10)
    const cachedMiddle = id('cached-middle', 20)
    const target = id('cached-target', 30)
    const first = patchRecord(installed, cachedMiddle, 5)
    const second = patchRecord(cachedMiddle, target, 6)

    // The intermediate can be produced on the fly from the installed source.
    expect(findNtePatchRoute(target, [first, second], lookup([installed]))?.steps)
      .toEqual([first, second])

    // Or a completed preview cache can be the source directly, saving the first
    // patch resource; sourceInCache distinguishes it from an installed source.
    const cachedRoute = findNtePatchRoute(target, [first, second], lookup([], [cachedMiddle]))
    expect(cachedRoute).toMatchObject({
      source: cachedMiddle,
      sourceInCache: true,
      steps: [second],
      remainingBytes: 6
    })
  })

  it('prefers fewer downloaded bytes over fewer steps, then fewer steps on equal bytes', () => {
    const source = id('multi-source', 10)
    const middle = id('multi-middle', 20)
    const target = id('cost-target', 30)
    const multiFirst = patchRecord(source, middle, 4)
    const multiSecond = patchRecord(middle, target, 6)
    const directSource = id('direct-source', 40)
    const expensiveDirect = patchRecord(directSource, target, 20)
    expect(findNtePatchRoute(
      target, [expensiveDirect, multiFirst, multiSecond], lookup([source, directSource])
    )?.steps).toEqual([multiFirst, multiSecond])

    const cheapDirect = patchRecord(directSource, target, 3)
    expect(findNtePatchRoute(
      target, [cheapDirect, multiFirst, multiSecond], lookup([source, directSource])
    )?.steps).toEqual([cheapDirect])

    const equalBytesDirect = patchRecord(directSource, target, 10)
    const equalBytesFirst = patchRecord(source, middle, 4)
    const equalBytesSecond = patchRecord(middle, target, 6)
    expect(findNtePatchRoute(
      target, [equalBytesFirst, equalBytesDirect, equalBytesSecond], lookup([source, directSource])
    )?.steps).toEqual([equalBytesDirect])
  })

  it('breaks exact cost/step ties by official record insertion order', () => {
    const target = id('tie-target', 30)
    const firstSource = id('tie-first', 10)
    const secondSource = id('tie-second', 11)
    const first = patchRecord(firstSource, target, 10)
    const second = patchRecord(secondSource, target, 10)
    const route = findNtePatchRoute(target, [first, second], lookup([firstSource, secondSource]))
    expect(route?.steps).toEqual([first])
    expect(route?.source).toEqual(firstSource)
  })

  it('excludes cycle edges and repeated identities', () => {
    const source = id('cycle-source', 10)
    const middle = id('cycle-middle', 20)
    const target = id('cycle-target', 30)
    const first = patchRecord(middle, target, 1)
    const cycle = patchRecord(target, middle, 1)
    const fromSource = patchRecord(source, middle, 1)
    const route = findNtePatchRoute(target, [first, cycle, fromSource], lookup([source]))
    expect(route?.steps).toEqual([fromSource, first])
    expect(route?.remainingBytes).toBe(2)
    expect(findNtePatchRoute(target, [first, cycle], lookup([]))).toBeNull()
  })

  it('returns a zero-step route when the target itself is installed or cached', () => {
    const target = id('already-there', 10)
    let calls = 0
    const installed = findNtePatchRoute(target, [], {
      source: () => {
        calls++
        return 'installed'
      }
    })
    expect(installed).toEqual({
      source: target,
      sourceInCache: false,
      steps: [],
      remainingBytes: 0
    })
    expect(calls).toBe(1)

    const cached = findNtePatchRoute(target, [], lookup([], [target]))
    expect(cached).toMatchObject({ source: target, sourceInCache: true, steps: [], remainingBytes: 0 })
  })

  it('returns null when no verified source is reachable', () => {
    const source = id('unavailable-source', 10)
    const target = id('unavailable-target', 20)
    const edge = patchRecord(source, target, 5)
    expect(findNtePatchRoute(target, [edge], lookup())).toBeNull()
    expect(findNtePatchRoute(target, [], lookup())).toBeNull()
    expect(findNtePatchRoute(id('no-edge', 99), [edge], lookup([source]))).toBeNull()
  })

  it('uses remaining patch bytes, including partial resources, and caches per resource', () => {
    const source = id('partial-source', 10)
    const middle = id('partial-middle', 20)
    const target = id('partial-target', 30)
    const patchMd5 = md5('shared-partial-patch')
    const first = patchRecord(source, middle, 10, { patchMd5 })
    const second = patchRecord(middle, target, 10, { patchMd5 })
    const calls: string[] = []
    const route = findNtePatchRoute(target, [first, second], {
      ...lookup([source]),
      remainingBytes: (patch) => {
        calls.push(patch.md5)
        return 4
      }
    })
    expect(route?.remainingBytes).toBe(8)
    expect(calls).toEqual([patchMd5])
  })

  it.each([-1, 11, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects an invalid remaining-bytes value: %s',
    (remaining) => {
      const source = id('bad-cost-source', 10)
      const target = id('bad-cost-target', 20)
      const edge = patchRecord(source, target, 10)
      expect(() => findNtePatchRoute(target, [edge], {
        ...lookup([source]),
        remainingBytes: () => remaining
      })).toThrow(RangeError)
    }
  )

  it('rejects an invalid source classification and invalid identities', () => {
    const source = id('bad-source', 10)
    const target = id('bad-target', 20)
    const edge = patchRecord(source, target, 5)
    expect(() => findNtePatchRoute(target, [edge], {
      source: () => 'weird' as never
    })).toThrow(TypeError)
    expect(() => findNtePatchRoute({ md5: 'bad', size: 1 }, [], lookup())).toThrow(TypeError)
    expect(() => findNtePatchRoute({ md5: md5('x'), size: -1 }, [], lookup())).toThrow(TypeError)
  })

  it('throws on checked byte-sum overflow instead of returning an unsafe cost', () => {
    const max = Number.MAX_SAFE_INTEGER
    const source = id('overflow-source', max - 20)
    const middle = id('overflow-middle', max - 10)
    const target = id('overflow-target', max)
    const first = patchRecord(source, middle, max - 5)
    const second = patchRecord(middle, target, max - 5)
    expect(() => findNtePatchRoute(target, [first, second], lookup([source]))).toThrow(RangeError)
  })

  it('handles long acyclic chains iteratively', () => {
    const nodes = Array.from({ length: 1200 }, (_, index) => id(`chain-${index}`, 100))
    const edges: NtePatchRecord[] = []
    for (let index = 0; index < nodes.length - 1; index++) {
      edges.push(patchRecord(nodes[index + 1], nodes[index], 1))
    }
    const route = findNtePatchRoute(nodes[0], edges, lookup([nodes[nodes.length - 1]]))
    expect(route?.steps).toHaveLength(nodes.length - 1)
    expect(route?.remainingBytes).toBe(nodes.length - 1)
    expect(route?.source).toEqual(nodes[nodes.length - 1])
  })
})
