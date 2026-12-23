import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { artifactName, assertTag, github, pages } from './release-source.mjs'
import { assetNames, mayBuildBatch, missingDraftAssets, verifyLocalAssets } from './release-assets.mjs'

const workflowPath = '.github/workflows/release.yml'
const freezeStep = 'Freeze the verified official batch'

function hasSuccessfulFreeze(jobs) {
  return jobs.some(job => job.steps?.some(step =>
    step.name === freezeStep && step.conclusion === 'success'))
}

async function originalRun(runId, source, repository, request = github) {
  if (!/^[1-9]\d*$/.test(runId ?? '')) throw new Error('缺少正式标签的原始运行 ID')
  const data = await request('/actions/runs/' + runId)
  if (data.event !== 'push' || data.path !== workflowPath || data.head_sha !== source.sha ||
      data.head_branch !== source.tag || data.repository?.full_name !== repository) {
    throw new Error('指定运行并非同一标签和提交的正式 push')
  }
  return data
}

async function artifactFor(runId, sha, list = pages) {
  const artifacts = await list('/actions/runs/' + runId + '/artifacts', 'artifacts')
  const matching = artifacts.filter(artifact => artifact.name === artifactName(sha))
  if (matching.length > 1) throw new Error('正式 push 存在多个候选批次')
  return matching[0]
}

// A corrected tag may build only after every earlier tag push for that tag was
// a completed failure at a different commit and never produced a frozen batch.
// Incomplete, cancelled and successful runs remain a permanent stop, and a
// matching artifact name is enough to stop even after the artifact expired.
export function assertPriorTagRunAllowed(run, source, repository) {
  if (!/^[1-9]\d*$/.test(String(run.id ?? '')) || run.event !== 'push' ||
      run.path !== workflowPath || run.head_branch !== source.tag ||
      run.repository?.full_name !== repository) {
    throw new Error('此前运行不属于同一正式标签发布流程')
  }
  if (typeof run.head_sha !== 'string' || !/^[0-9a-f]{40}$/.test(run.head_sha)) {
    throw new Error('此前正式标签运行的提交无效')
  }
  if (run.head_sha === source.sha) {
    throw new Error('同一提交的正式标签已有独立发布运行，不能创建第二批候选产物')
  }
  if (run.status !== 'completed' || run.conclusion !== 'failure') {
    throw new Error('此前正式标签运行未以失败完成，不能创建新的候选产物')
  }
  const attempts = Number(run.run_attempt)
  if (!Number.isSafeInteger(attempts) || attempts < 1) {
    throw new Error('此前正式标签运行的尝试次数无效')
  }
  return attempts
}

async function assertPriorTagRunsAllowFirstBatch({ runId, source, repository, list }) {
  const others = await list('/actions/workflows/release.yml/runs?event=push&branch=' +
    encodeURIComponent(source.tag), 'workflow_runs')
  for (const run of others) {
    if (String(run.id) === String(runId)) continue
    const attempts = assertPriorTagRunAllowed(run, source, repository)
    const artifacts = await list('/actions/runs/' + run.id + '/artifacts', 'artifacts')
    if (artifacts.some(artifact => artifact.name === artifactName(run.head_sha))) {
      throw new Error('此前提交的候选批次已冻结，即使产物已过期也不能重新构建')
    }
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const jobs = await list('/actions/runs/' + run.id + '/attempts/' + attempt + '/jobs', 'jobs')
      if (hasSuccessfulFreeze(jobs)) {
        throw new Error('此前正式标签运行曾成功冻结候选批次，不能重新构建')
      }
    }
  }
}

export async function createBatch(source, {
  runId = process.env.GITHUB_RUN_ID,
  attempt = Number(process.env.GITHUB_RUN_ATTEMPT),
  repository = process.env.GITHUB_REPOSITORY,
  request = github,
  list = pages,
  output = line => appendFile(process.env.GITHUB_OUTPUT, line)
} = {}) {
  await originalRun(runId, source, repository, request)
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error('Actions 运行次数无效')
  await assertPriorTagRunsAllowFirstBatch({ runId, source, repository, list })
  const artifact = await artifactFor(runId, source.sha, list)
  let frozen = false
  if (!artifact) {
    for (let prior = 1; prior < attempt; prior++) {
      const jobs = await list('/actions/runs/' + runId + '/attempts/' + prior + '/jobs', 'jobs')
      frozen ||= hasSuccessfulFreeze(jobs)
    }
  }
  const reused = !mayBuildBatch(artifact, frozen)
  await output('reused=' + reused + '\n')
  return { reused, artifact }
}

export async function selectBatch(source, {
  runId = process.env.GITHUB_EVENT_NAME === 'push'
    ? process.env.GITHUB_RUN_ID : process.env.RETRY_SOURCE_RUN,
  repository = process.env.GITHUB_REPOSITORY,
  request = github,
  list = pages,
  output = line => appendFile(process.env.GITHUB_OUTPUT, line)
} = {}) {
  await originalRun(runId, source, repository, request)
  const artifact = await artifactFor(runId, source.sha, list)
  if (!artifact || artifact.expired || !/^sha256:[0-9a-f]{64}$/i.test(artifact.digest ?? '')) {
    throw new Error('原始标签 push 的冻结批次不可用，禁止重新打包覆盖')
  }
  const selected = { runId, artifactId: artifact.id, artifactDigest: artifact.digest }
  for (const [key, value] of Object.entries(selected)) await output(key + '=' + value + '\n')
  return selected
}

// GitHub's release list can trail a successful draft creation by a short
// interval. Retry only a read that the caller marks incomplete; a present but
// mismatched draft must throw from `complete` so it is never retried as the
// same batch. Reads never mutate assets.
export async function retryMissingRead(read, complete, {
  attempts = 5,
  delayMs = 1000,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  if (!Number.isSafeInteger(attempts) || attempts < 1 ||
      !Number.isSafeInteger(delayMs) || delayMs < 0) {
    throw new Error('发布列表重试参数无效')
  }
  for (let attempt = 1; ; attempt++) {
    const value = await read()
    if (complete(value) || attempt >= attempts) return value
    await wait(delayMs)
  }
}

export async function publishBatch(source, {
  dir = resolve(process.argv[4]),
  runId = process.env.RELEASE_RUN_ID,
  artifactId = process.env.RELEASE_ARTIFACT_ID,
  artifactDigest = process.env.RELEASE_ARTIFACT_DIGEST,
  repository = process.env.GITHUB_REPOSITORY,
  request = github,
  list = pages
} = {}) {
  const artifact = await artifactFor(runId, source.sha, list)
  if (!artifact || artifact.expired || String(artifact.id) !== artifactId ||
      artifact.digest !== artifactDigest) throw new Error('冻结产物身份改变')
  await originalRun(runId, source, repository, request)
  const recordedSource = JSON.parse(await readFile(join(dir, 'release-source.json'), 'utf8'))
  if (['version', 'electron', 'tag', 'sha', 'tree', 'exactCi'].some(
    key => recordedSource[key] !== source[key])) throw new Error('候选批次的源码证据不符')
  const verification = JSON.parse(await readFile(join(dir, 'windows-verification.json'), 'utf8'))
  const assets = await verifyLocalAssets(dir, source.version, source.electron)
  if (verification.runId !== runId || verification.sha !== source.sha || verification.tree !== source.tree ||
      verification.version !== source.version || verification.electron !== source.electron ||
      verification.entryMode !== 'requireAdministrator' || verification.runtimeMode !== 'asInvoker' ||
      !['freshInstall', 'launched', 'overwriteUpgrade', 'historyPreserved', 'backupVerified', 'payloadMatchesInstalled', 'uninstalled']
        .every(key => verification[key] === true) ||
      !assetNames(source.version).every(name => verification.assets?.[name]?.size === assets[name].size &&
        verification.assets[name].sha256 === assets[name].sha256)) {
    throw new Error('冻结产物缺少同一文件的 Windows 安装、启动和覆盖升级证据')
  }
  const hash = createHash('sha256').update(JSON.stringify(assets)).digest('hex')
  const marker = '<!-- KevinLauncher: source=' + source.sha + ' run=' + runId + ' files=' + hash + ' -->'
  const title = 'KevinLauncher ' + source.version
  const manifest = JSON.parse(await readFile(join(dir, 'update-manifest.json'), 'utf8'))
  const notes = (await readFile(join(dir, 'RELEASE_NOTES.md'), 'utf8')).trim()
  if (!notes || notes !== manifest.notes) throw new Error('发布说明与更新清单不一致')
  const notesFile = join(dir, 'publish-notes.md')
  const verificationLink = 'https://github.com/' + repository + '/actions/runs/' + runId
  await writeFile(notesFile, notes + '\n\n' + marker + '\n<!-- Verification: ' + verificationLink + ' -->\n')
  const gh = (...args) => execFileSync('gh', [...args, '--repo', repository], {
    stdio: 'inherit', windowsHide: true
  })
  const loadRelease = async () => {
    const all = await pages('/releases')
    const matching = all.filter(release => release.tag_name === source.tag)
    if (matching.length > 1) throw new Error('同名正式标签有多个发布记录')
    return matching[0]
  }
  await assertTag(source.tag, source.sha)
  let release = await loadRelease()
  if (!release) {
    gh('release', 'create', source.tag, '--verify-tag', '--draft', '--title', title, '--notes-file', notesFile)
    release = await retryMissingRead(loadRelease, value => value !== undefined)
    if (!release) throw new Error('创建草稿后发布列表未返回同名版本')
  }
  const missing = missingDraftAssets(release, assets, marker)
  if (!release.draft) {
    console.log('正式发布已完成，同一批资产保持原样')
  } else {
    for (const file of missing) gh('release', 'upload', source.tag, join(dir, file))
    const checked = await retryMissingRead(loadRelease,
      value => value !== undefined && missingDraftAssets(value, assets, marker).length === 0)
    if (!checked?.draft || missingDraftAssets(checked, assets, marker).length) throw new Error('草稿资产校验失败')
    await assertTag(source.tag, source.sha)
    gh('release', 'edit', source.tag, '--draft=false')
  }
}

async function main() {
  const command = process.argv[2]
  const sourceFile = process.argv[3]
  const source = JSON.parse(await readFile(sourceFile, 'utf8'))
  if (command === 'new') await createBatch(source)
  else if (command === 'select') await selectBatch(source)
  else if (command === 'publish') await publishBatch(source)
  else throw new Error('预期子命令 new、select 或 publish')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
