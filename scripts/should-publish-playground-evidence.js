import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPlaygroundInputPath, loadManifest, normalizeEol, readImage, ROOT } from './playground-evidence-lib.js'

function gitChangedFiles(fromRevision, root = ROOT) {
  if (!/^[a-f0-9]{40}$/.test(String(fromRevision ?? ''))) return null
  try {
    execFileSync('git', ['-C', root, 'cat-file', '-e', `${fromRevision}^{commit}`], { stdio: 'ignore' })
    const output = execFileSync('git', ['-C', root, 'diff', '--name-only', `${fromRevision}..HEAD`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return normalizeEol(output).split('\n').map((item) => item.trim()).filter(Boolean)
  } catch {
    return null
  }
}

export function evaluatePublishDecision({ force = false, root = ROOT, diffProvider = gitChangedFiles } = {}) {
  if (force) return { publish: true, reason: '手动指定强制刷新证据' }
  const manifest = loadManifest()
  const changedByRevision = new Map()
  const changedInputs = new Set()

  for (const entry of manifest) {
    const key = `${entry.product}/${entry.id}`
    const directory = path.join(root, 'demos', entry.product, entry.id)
    const captureFile = path.join(directory, 'capture.json')
    const replayFile = path.join(directory, 'replay.json')
    if (!fs.existsSync(captureFile) || !fs.existsSync(replayFile)) {
      return { publish: true, reason: `缺少已提交证据：${key}` }
    }
    let capture
    let replay
    try {
      capture = JSON.parse(normalizeEol(fs.readFileSync(captureFile, 'utf8')))
      replay = JSON.parse(normalizeEol(fs.readFileSync(replayFile, 'utf8')))
    } catch {
      return { publish: true, reason: `已提交证据 JSON 损坏：${key}` }
    }
    if (capture.exitCode !== 0 || replay.evidenceStatus !== 'verified') {
      return { publish: true, reason: `已提交证据未处于 verified 状态：${key}` }
    }
    const pinnedImage = readImage(entry.product)
    if (replay.image?.reference !== pinnedImage.reference || replay.image?.digest !== pinnedImage.digest) {
      return { publish: true, reason: `镜像锁已更新：${key}` }
    }
    const revision = capture.sourceRevision
    if (!changedByRevision.has(revision)) {
      changedByRevision.set(revision, diffProvider(revision, root))
    }
    const files = changedByRevision.get(revision)
    if (files === null) {
      return { publish: true, reason: `无法追溯基线提交 ${revision ?? 'unknown'}（${key}）` }
    }
    for (const file of files) {
      if (isPlaygroundInputPath(file)) changedInputs.add(file)
    }
  }

  if (changedInputs.size > 0) {
    const sample = [...changedInputs].sort().slice(0, 5).join(', ')
    return { publish: true, reason: `实验源码或镜像配置已变更（${sample}）`, changedInputs: [...changedInputs].sort() }
  }
  return { publish: false, reason: '已提交证据完整且实验源码与镜像锁均未变化' }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const force = process.argv.includes('--force')
  const outputAt = process.argv.indexOf('--output')
  const outputFile = outputAt >= 0 ? process.argv[outputAt + 1] : undefined
  const decision = evaluatePublishDecision({ force })
  if (outputFile) {
    fs.mkdirSync(path.dirname(outputFile), { recursive: true })
    fs.writeFileSync(outputFile, `${JSON.stringify(decision, null, 2)}\n`, 'utf8')
  }
  console.log(JSON.stringify(decision))
}
