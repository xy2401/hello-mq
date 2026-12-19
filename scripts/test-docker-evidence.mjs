import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { collectEvidence } from './collect-docker-evidence.js'

// 只读重放已有 CLI 日志。模拟 run.sh 的输出时去掉上次导入的断言头。
function fixture({ dir }) {
  return file => {
    const text = fs.readFileSync(path.join(dir, file), 'utf8')
    return file === 'assert.out.txt' ? text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '') : text
  }
}

test('八个采集产品分别取本次实际步骤和完整通过断言', () => {
  const outputs = collectEvidence(fixture)
  const assertions = [...outputs].filter(([file]) => path.basename(file) === 'assert.out.txt')
  assert.equal(assertions.length, 8)
  for (const [file, content] of assertions) {
    assert.match(content, /^status: verified$/m)
    assert.match(content, /^dockerImage: "\S+@sha256:[a-f0-9]{64}"$/m)
    assert.match(content, /RESULT: all assertions passed\n$/)
    const dir = path.dirname(file)
    const session = outputs.get(path.join(dir, 'session.out.txt'))
    assert.match(session, /## status/)
    if (dir.endsWith(path.join('nats', 'docker'))) assert.match(session, /## subsz/)
    if (dir.endsWith(path.join('artemis', 'docker'))) assert.match(session, /## browser/)
  }
})

test('首个失败的子进程终止后续采集', () => {
  let attempts = 0
  assert.throws(() => collectEvidence(() => { attempts++; throw new Error('process failed') }), /process failed/)
  assert.equal(attempts, 1)
})

test('已包装的快照、失败或缺失的断言不能重标为验证通过', () => {
  for (const body of [
    '---\nstatus: verified\n---\nPASS x: 1\nRESULT: all assertions passed',
    'FAIL x: 0\nRESULT: 1 assertion(s) FAILED',
    'PASS binCount: 1\nRESULT: all assertions passed',
    '', 'PENDING: no data',
  ]) {
    assert.throws(() => collectEvidence(run => file => file === 'assert.out.txt' ? body : fixture(run)(file)))
  }
})

test('缺清单或任一步骤无日志即拒绝整批', () => {
  for (const missing of ['bin-list.out.txt', 'produce.out.txt', 'browser.out.txt', 'subsz.out.txt']) {
    assert.throws(() => collectEvidence(run => file => file === missing ? ' ' : fixture(run)(file)), /缺少本轮原始输出/)
  }
})
