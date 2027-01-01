import { describe, expect, test } from 'vitest'
import { assertPriorTagRunAllowed, createBatch, retryMissingRead, selectBatch } from '../scripts/release-batch.mjs'
import { missingDraftAssets } from '../scripts/release-assets.mjs'

const tag = 'v3.1.0'
const oldSha = 'da24b598e4448420618d0526716b6e572b7842ad'
const newSha = '0123456789abcdef0123456789abcdef01234567'
const repository = 'KevinYuHere/KevinLauncher'
const workflowPath = '.github/workflows/release.yml'
const freezeStep = 'Freeze the verified official batch'
const digest = 'sha256:' + 'c'.repeat(64)
const source = { version: '3.1.0', tag, sha: newSha }

interface WorkflowRun {
  id: number
  event: string
  path: string
  head_sha: string
  head_branch: string
  status: string
  conclusion: string | null
  run_attempt: number
  repository: { full_name: string }
}

function run(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 47548631090,
    event: 'push',
    path: workflowPath,
    head_sha: oldSha,
    head_branch: tag,
    status: 'completed',
    conclusion: 'failure',
    run_attempt: 1,
    repository: { full_name: repository },
    ...overrides
  }
}

function fakeList({
  runs = [] as WorkflowRun[],
  artifacts = {} as Record<string, unknown[]>,
  jobs = {} as Record<string, unknown[]>
} = {}) {
  const calls: string[] = []
  const list = async (path: string): Promise<unknown[]> => {
    calls.push(path)
    if (path.startsWith('/actions/workflows/release.yml/runs?')) return runs
    const artifactMatch = /^\/actions\/runs\/(\d+)\/artifacts$/.exec(path)
    if (artifactMatch) return artifacts[artifactMatch[1]] ?? []
    const attemptMatch = /^\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/.exec(path)
    if (attemptMatch) return jobs[attemptMatch[1] + '/' + attemptMatch[2]] ?? []
    throw new Error('unexpected API path: ' + path)
  }
  return { list, calls }
}

async function decide({
  runs = [] as WorkflowRun[],
  artifacts = {} as Record<string, unknown[]>,
  jobs = {} as Record<string, unknown[]>,
  attempt = 1,
  current = run({ id: 200, head_sha: newSha })
} = {}) {
  const lines: string[] = []
  const { list, calls } = fakeList({ runs, artifacts, jobs })
  const result = await createBatch(source, {
    runId: String(current.id),
    attempt,
    repository,
    request: async (path: string) => {
      expect(path).toBe('/actions/runs/' + current.id)
      return current
    },
    list,
    output: async (line: string) => { lines.push(line) }
  })
  return { ...result, lines, calls }
}

describe('v3.1.0 release batch recovery', () => {
  test('allows the first candidate after the only earlier tag run failed at another commit', async () => {
    const { reused, lines, calls } = await decide({ runs: [run()] })
    expect(reused).toBe(false)
    expect(lines).toEqual(['reused=false\n'])
    expect(calls).toEqual([
      '/actions/workflows/release.yml/runs?event=push&branch=v3.1.0',
      '/actions/runs/47548631090/artifacts',
      '/actions/runs/47548631090/attempts/1/jobs',
      '/actions/runs/200/artifacts'
    ])
  })

  test.each([
    ['queued', null],
    ['in_progress', null],
    ['completed', 'cancelled'],
    ['completed', 'success'],
    ['completed', 'timed_out'],
    ['completed', 'neutral']
  ])('refuses a prior run that is %s/%s', async (status, conclusion) => {
    await expect(decide({ runs: [run({ status, conclusion })] })).rejects.toThrow('未以失败完成')
  })

  test('refuses a separate tag push at the corrected commit', async () => {
    await expect(decide({ runs: [run({ head_sha: newSha })] })).rejects.toThrow('同一提交')
  })

  test('refuses the exact old-SHA frozen artifact even after it expired', async () => {
    await expect(decide({
      runs: [run()],
      artifacts: { '47548631090': [{ id: 1, name: 'official-release-' + oldSha, expired: true }] }
    })).rejects.toThrow('已冻结')
  })

  test('does not treat an artifact named for a different SHA as the old frozen batch', async () => {
    const { reused } = await decide({
      runs: [run()],
      artifacts: { '47548631090': [{ id: 1, name: 'official-release-' + newSha, expired: true }] }
    })
    expect(reused).toBe(false)
  })

  test('refuses a successful freeze on any earlier attempt even with no artifact left', async () => {
    await expect(decide({
      runs: [run({ run_attempt: 2 })],
      jobs: {
        '47548631090/1': [{ steps: [{ name: freezeStep, conclusion: 'success' }] }],
        '47548631090/2': []
      }
    })).rejects.toThrow('曾成功冻结')
  })

  test('ignores skipped or failed freeze steps', async () => {
    const { reused } = await decide({
      runs: [run()],
      jobs: {
        '47548631090/1': [{
          steps: [
            { name: freezeStep, conclusion: 'skipped' },
            { name: freezeStep, conclusion: 'failure' }
          ]
        }]
      }
    })
    expect(reused).toBe(false)
  })

  test('does not accept a prior release run from another workflow, tag or repository', () => {
    for (const candidate of [
      run({ event: 'workflow_dispatch' }),
      run({ path: '.github/workflows/ci.yml' }),
      run({ head_branch: 'main' }),
      run({ repository: { full_name: 'someone/else' } })
    ]) {
      expect(() => assertPriorTagRunAllowed(candidate, source, repository)).toThrow('不属于')
    }
    expect(() => assertPriorTagRunAllowed(run({ head_sha: 'abc' }), source, repository)).toThrow('提交无效')
    expect(() => assertPriorTagRunAllowed(run({ run_attempt: 0 }), source, repository)).toThrow('尝试次数无效')
  })
})

describe('same-run release retry immutability', () => {
  test('reuses the exact candidate artifact from the same run', async () => {
    const { reused, lines, calls } = await decide({
      artifacts: { '200': [{ id: 9, name: 'official-release-' + newSha, expired: false }] }
    })
    expect(reused).toBe(true)
    expect(lines).toEqual(['reused=true\n'])
    expect(calls).not.toContain('/actions/runs/200/attempts/1/jobs')
  })

  test('refuses an expired current candidate artifact', async () => {
    await expect(decide({
      artifacts: { '200': [{ id: 9, name: 'official-release-' + newSha, expired: true }] }
    })).rejects.toThrow('不能重新构建')
  })

  test('refuses a current-run rerun after a successful freeze lost its artifact', async () => {
    await expect(decide({
      attempt: 2,
      jobs: { '200/1': [{ steps: [{ name: freezeStep, conclusion: 'success' }] }] }
    })).rejects.toThrow('不能重新构建')
  })

  test('allows a current-run rerun to build when no attempt froze', async () => {
    const { reused } = await decide({ attempt: 2 })
    expect(reused).toBe(false)
  })

  test('select keeps the original frozen run and exact source SHA', async () => {
    const lines: string[] = []
    const { list } = fakeList({
      artifacts: { '200': [{ id: 9, name: 'official-release-' + newSha, expired: false, digest }] }
    })
    const selected = await selectBatch(source, {
      runId: '200',
      repository,
      request: async (path: string) => {
        expect(path).toBe('/actions/runs/200')
        return run({ id: 200, head_sha: newSha })
      },
      list,
      output: async (line: string) => { lines.push(line) }
    })
    expect(selected).toEqual({ runId: '200', artifactId: 9, artifactDigest: digest })
    expect(lines).toEqual([
      'runId=200\n',
      'artifactId=9\n',
      'artifactDigest=' + digest + '\n'
    ])
  })

  test('select refuses an expired artifact or a run at the older SHA', async () => {
    const expired = fakeList({
      artifacts: { '200': [{ id: 9, name: 'official-release-' + newSha, expired: true, digest }] }
    })
    await expect(selectBatch(source, {
      runId: '200',
      repository,
      request: async () => run({ id: 200, head_sha: newSha }),
      list: expired.list,
      output: async () => {}
    })).rejects.toThrow('冻结批次不可用')

    const older = fakeList({})
    await expect(selectBatch(source, {
      runId: String(run().id),
      repository,
      request: async () => run(),
      list: older.list,
      output: async () => {}
    })).rejects.toThrow('并非同一标签和提交')
  })
})

describe('release draft propagation', () => {
  const marker = '<!-- KevinLauncher: source=' + newSha + ' run=47565936970 files=' + 'a'.repeat(64) + ' -->'
  const assets = { 'KevinLauncher-3.1.0-app.zip': { sha256: 'b'.repeat(64), size: 10 } }
  const draft = { draft: true, prerelease: false, body: marker, assets: [] as unknown[] }
  const complete = (release: any) =>
    release !== undefined && missingDraftAssets(release, assets, marker).length === 0

  test('retries only a missing list response and stops once the draft appears', async () => {
    const responses = [undefined, undefined, draft]
    const waits: number[] = []
    let reads = 0
    const found = await retryMissingRead(async () => responses[reads++], value => value !== undefined, {
      attempts: 5,
      delayMs: 10,
      wait: async (ms: number) => { waits.push(ms) }
    })
    expect(found).toBe(draft)
    expect(reads).toBe(3)
    expect(waits).toEqual([10, 10])
  })

  test('returns after the bounded attempts when the list stays empty', async () => {
    const waits: number[] = []
    let reads = 0
    const found = await retryMissingRead(async () => { reads++; return undefined }, () => false, {
      attempts: 3,
      delayMs: 10,
      wait: async (ms: number) => { waits.push(ms) }
    })
    expect(found).toBeUndefined()
    expect(reads).toBe(3)
    expect(waits).toEqual([10, 10])
  })

  test('never retries a mismatched draft or a conflicting asset digest', async () => {
    const wait = async () => { throw new Error('must not retry a mismatched batch') }
    let reads = 0
    await expect(retryMissingRead(async () => {
      reads++
      return { ...draft, body: 'different run' }
    }, complete, { attempts: 5, delayMs: 10, wait })).rejects.toThrow('批次不符')
    expect(reads).toBe(1)

    reads = 0
    await expect(retryMissingRead(async () => {
      reads++
      return {
        ...draft,
        assets: [{
          name: 'KevinLauncher-3.1.0-app.zip',
          size: 10,
          state: 'uploaded',
          digest: 'sha256:' + 'c'.repeat(64)
        }]
      }
    }, complete, { attempts: 5, delayMs: 10, wait })).rejects.toThrow('远端资产冲突')
    expect(reads).toBe(1)
  })

  test('retries only missing assets after upload and accepts them with the exact digest', async () => {
    const uploaded = {
      name: 'KevinLauncher-3.1.0-app.zip',
      size: 10,
      state: 'uploaded',
      digest: 'sha256:' + 'b'.repeat(64)
    }
    const responses = [draft, { ...draft, assets: [uploaded] }]
    const waits: number[] = []
    let reads = 0
    const found = await retryMissingRead(async () => responses[reads++], complete, {
      attempts: 3,
      delayMs: 10,
      wait: async (ms: number) => { waits.push(ms) }
    })
    expect(found).toEqual({ ...draft, assets: [uploaded] })
    expect(reads).toBe(2)
    expect(waits).toEqual([10])
  })
})
