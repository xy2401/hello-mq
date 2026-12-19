#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const imageKeys = {
  'activemq-classic': 'ACTIVEMQ_CLASSIC_IMAGE', artemis: 'ARTEMIS_IMAGE', kafka: 'KAFKA_IMAGE',
  nats: 'NATS_IMAGE', pulsar: 'PULSAR_IMAGE', rabbitmq: 'RABBITMQ_IMAGE',
  'redis-streams': 'REDIS_IMAGE', rocketmq: 'ROCKETMQ_IMAGE',
}

function sessionSteps(product) {
  if (product === 'nats') return ['status', 'gap', 'varz', 'connz', 'subsz']
  const steps = ['status', 'create', 'produce', 'consume']
  if (product === 'artemis') steps.push('browser')
  return [...steps, 'verify']
}

// 仅接受同一批脚本产出的原始日志。不读取已发布的快照来补齐本次缺口。
export function collectEvidence(runLab) {
  const lock = fs.readFileSync(path.join(root, '.env.versions'), 'utf8')
  const images = Object.fromEntries([...lock.matchAll(/^([A-Z0-9_]+_IMAGE)=(\S+@sha256:[a-f0-9]{64})\s*$/gm)]
    .map(([, key, value]) => [key, value]))
  const outputs = new Map()
  for (const [product, key] of Object.entries(imageKeys)) {
    const image = images[key]
    if (!image) throw new Error(`.env.versions 缺少有效的 ${key} 镜像摘要`)
    const dir = path.join(root, 'demos', product, 'docker')
    const steps = sessionSteps(product)
    const read = runLab({ dir, product, key, image })
    const raw = {}
    for (const name of ['bin-list', ...steps, 'assert']) {
      const file = name + '.out.txt'
      const text = read(file)
      if (!text?.trim() || /^(?:---|PENDING:|FAIL\b)/.test(text.trim())) {
        throw new Error(`${product}/${file} 缺少本轮原始输出`)
      }
      raw[name] = text.trim()
      if (name !== 'assert') outputs.set(path.join(dir, file), text)
    }
    const assertions = raw.assert.split(/\r?\n/)
    const script = fs.readFileSync(path.join(dir, 'run.sh'), 'utf8')
    const expected = [...script.matchAll(/^assert_eq "([^"]+)"/gm)].map(match => match[1])
    if (assertions.pop() !== 'RESULT: all assertions passed' || !expected.length ||
        assertions.length !== expected.length ||
        assertions.some((line, index) => line.match(/^PASS ([^:]+): .+$/)?.[1] !== expected[index])) {
      throw new Error(`${product} 断言未全部通过`)
    }
    const capturedAt = new Date().toISOString()
    const evidence = {
      inventory: raw['bin-list'],
      session: steps.map(step => `## ${step}\n${raw[step]}`).join('\n\n'),
      assert: raw.assert,
    }
    for (const [kind, body] of Object.entries(evidence)) {
      outputs.set(path.join(dir, kind + '.out.txt'), `---\nstatus: verified\ncapturedAt: "${capturedAt}"\ndockerImage: "${image}"\nexitCode: 0\n---\n${body}\n`)
    }
  }
  return outputs
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const artifacts = path.join(root, '.artifacts')
  fs.mkdirSync(artifacts, { recursive: true })
  const batch = fs.mkdtempSync(path.join(artifacts, 'docker-evidence-'))
  console.log(`本批 CLI 采集日志目录 ${batch}`)
  const outputs = collectEvidence(({ dir, product, key, image }) => {
    const output = path.join(batch, product)
    fs.mkdirSync(output)
    execFileSync('bash', [path.join(dir, 'run.sh')], {
      cwd: root, stdio: 'inherit', env: { ...process.env, [key]: image, HELLO_MQ_DOCKER_OUTPUT: output },
    })
    return file => fs.readFileSync(path.join(output, file), 'utf8')
  })
  // 任一命令失败或断言不完整时，直接退出并保留诊断，旧批次不受影响。
  for (const [file, text] of outputs) fs.writeFileSync(file, text)
  fs.rmSync(batch, { recursive: true })
  console.log('MQ CLI 采集及断言全部通过，已更新工具清单、会话与断言快照。')
}
