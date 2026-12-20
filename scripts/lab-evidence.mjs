import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { validateOrigin } from './shared-capture/capture/provenance.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const text = file => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const digest = /^[0-9a-f]{64}$/

export function isPodmanLab(id) {
  return /^(nats|artemis|rocketmq|pulsar)\/(?!docker$)[a-z0-9-]+$/.test(id)
}

export function verifyLab(root, lab) {
  assert(isPodmanLab(lab), 'Unknown Podman lab: ' + lab)
  const [product] = lab.split('/')
  const dir = path.join(root, 'demos', lab)
  const { recordSha256, ...record } = JSON.parse(text(path.join(dir, 'capture.json')))
  assert.equal(recordSha256, hash(JSON.stringify(record)))
  assert.equal(record.schemaVersion, 1)
  assert.equal(record.lab, lab)
  validateOrigin(record.origin)
  assert.equal(record.origin.sourceRepository, 'https://github.com/xy2401/hello-mq')
  assert(!record.origin.sourceDirty && !record.origin.toolDirty)
  assert(Number.isFinite(Date.parse(record.capturedAt)) && record.durationMs > 0)
  assert.deepEqual(record.command, ['bash', 'run.sh'])
  assert.equal(record.exitCode, 0)
  const jar = 'demos/' + product + '/target/hello-mq-' + product + '.jar'
  for (const required of ['.env.versions', 'demos/shared/run-common.sh', 'demos/' + lab + '/docker-compose.yml', 'demos/' + lab + '/run.sh', jar]) {
    assert.match(record.sources[required], digest)
  }
  for (const [file, sha] of Object.entries(record.sources)) {
    // The original binary is identified by its digest. Rebuilds are not evidence of the original bytes.
    if (file === jar) continue
    assert(!file.split('/').includes('..') && /^(?:\.env\.versions|demos\/[a-zA-Z0-9_./-]+)$/.test(file))
    assert.equal(hash(text(path.join(root, file))), sha, 'Changed lab input: ' + file)
  }
  const locks = text(path.join(root, '.env.versions'))
  for (const [key, image] of Object.entries(record.images)) {
    assert.match(image.id, /^sha256:[a-f0-9]{64}$/)
    const name = key === 'probe' ? 'NATS_PROBE_IMAGE' : key
    const pin = locks.split('\n').find(line => line.startsWith(name + '='))?.split('=')[1]
    assert(pin && pin.includes('@sha256:'))
    const repo = pin.split('@')[0].split(':')[0]
    const canonical = repo.includes('/') ? repo : 'library/' + repo
    assert.equal(image.ref, (canonical.startsWith('docker.io/') ? canonical : 'docker.io/' + canonical) + '@' + pin.split('@')[1])
  }
  assert(record.images.TEMURIN_JRE_IMAGE && record.images[product.toUpperCase() + '_IMAGE'])
  assert(Object.keys(record.services).length > 1)
  for (const service of Object.values(record.services)) assert(Object.hasOwn(record.images, service.image))
  for (const [file, sha] of Object.entries(record.files)) {
    assert.match(file, /^[\w-]+\.out\.txt$/)
    assert.equal(hash(text(path.join(dir, file))), sha, 'Changed lab output: ' + file)
  }
  assert(record.files['assert.out.txt'] && Object.keys(record.files).length > 1)
  assert.match(text(path.join(dir, 'assert.out.txt')), /^(?:PASS [^\n]+\n)+RESULT: all assertions passed\n$/)
  return record
}
