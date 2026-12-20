// Use the same client JARs, Compose dependencies, run.sh orchestration and business
// assertions as the Docker labs. Only the container engine and staging area change.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse } from 'yaml'

const root = fileURLToPath(new URL('../', import.meta.url))
const tools = path.resolve(process.env.HELLO_DOCKER_HOME ?? path.resolve(root, '../hello-docker'))
const load = file => import(pathToFileURL(path.join(tools, 'scripts', file)))
const { createSession, publish } = await load('examples/collect.mjs')
const { withServices } = await load('examples/services.mjs')
const { parseEnv } = await load('lib/manifest.mjs')
const hash = value => createHash('sha256').update(value).digest('hex')
const read = file => fs.readFileSync(path.resolve(root, file), 'utf8').replaceAll('\r\n', '\n')
const locks = parseEnv(read('.env.versions'))
const ids = process.argv.slice(2)
assert(ids.length && ids.every(id => /^(nats|artemis|rocketmq|pulsar)\/[a-z0-9-]+$/.test(id) &&
  id.split('/')[1] !== 'docker' && fs.existsSync(path.join(root, 'demos', id, 'run.sh'))), 'Select product/lab')
const session = await createSession(root, 'podman')
assert(!session.origin.sourceDirty && !session.origin.toolDirty, 'Commit the source and tools before capturing')
console.log('Source', session.origin.sourceSha, 'tool', session.origin.toolSha)

function stage(tmp, lab) {
  const [product] = lab.split('/')
  const folder = 'demos/' + lab
  const jar = 'demos/' + product + '/target/hello-mq-' + product + '.jar'
  const sources = {}
  function copy(file) {
    const input = file === jar ? fs.readFileSync(path.join(root, file)) : read(file)
    const dest = path.join(tmp, file)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, input)
    sources[file] = hash(input)
  }
  for (const f of ['.env.versions', folder + '/docker-compose.yml', folder + '/run.sh',
    'demos/shared/run-common.sh', jar]) copy(f)
  for (const name of fs.readdirSync(path.join(root, 'demos/shared/fixtures'))) {
    if (name.endsWith('.json')) copy('demos/shared/fixtures/' + name)
  }
  if (product === 'rocketmq') copy('demos/rocketmq/broker.conf')
  if (product === 'artemis') copy('demos/artemis/broker.xml')
  const manifest = parse(read(folder + '/docker-compose.yml'), { merge: true })
  const refs = {}
  const services = {}
  for (const [name, spec] of Object.entries(manifest.services)) {
    for (const key of Object.keys(spec)) {
      assert(['image', 'volumes', 'depends_on', 'command', 'environment', 'hostname', 'healthcheck', 'ports'].includes(key), key)
    }
    const key = spec.image.match(/^\$\{([A-Z0-9_]+_IMAGE):\?[^}]+\}$/)?.[1]
    assert(key && locks[key], 'Unknown image: ' + spec.image)
    const repository = locks[key].split('@')[0].split(':')[0]
    refs[key] = 'docker.io/' + (repository.includes('/') ? '' : 'library/') + repository + '@' + locks[key].split('@')[1]
    const test = spec.healthcheck?.test
    const health = test?.[0] === 'CMD-SHELL' ? ['sh', '-c', test[1]] : test?.slice(1)
    const mounts = (spec.volumes ?? []).map(volume => {
      const [from, target, mode = 'rw'] = volume.split(':')
      const source = from.startsWith('.') ? path.posix.join(folder, from) : from
      return [source, target, mode]
    })
    services[name] = { image: key, command: spec.command, hostname: spec.hostname,
      environment: spec.environment, depends_on: spec.depends_on, mounts, health }
  }
  if (product === 'nats') refs.probe = locks.NATS_PROBE_IMAGE
  return { folder, sources, config: { root: tmp, refs, services, volumes: manifest.volumes } }
}

async function collect(lab) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-lab-'))
  const start = Date.now()
  try {
    const { folder, sources, config } = stage(tmp, lab)
    const dir = path.join(tmp, folder)
    const records = await withServices(session, config, async stack => {
      const state = path.join(tmp, 'stack.json')
      fs.writeFileSync(state, JSON.stringify(stack.config), { mode: 0o600 })
      const run = spawnSync('bash', ['run.sh'], {
        cwd: dir, encoding: 'utf8', timeout: 900_000,
        env: { ...process.env, HELLO_CAPTURE_STACK: state, HELLO_DOCKER_HOME: tools, HELLO_MQ_REPLAY_CAPTURE: '0' },
      })
      const assertion = fs.readFileSync(path.join(dir, 'assert.out.txt'), 'utf8')
      if (run.status !== 0 || run.error || !/^(?:PASS [^\n]+\n)+RESULT: all assertions passed\n$/.test(assertion)) {
        console.error(lab, run.error || run.status, run.stdout.slice(-900), run.stderr.slice(-1800), assertion)
        for (const name of Object.keys(config.services)) {
          const state = stack.inspect(name)?.State
          if (state && (state.ExitCode || state.Running || name === 'setup')) {
            console.error(name, state.Status, state.ExitCode, stack.logs(name, 10).slice(-900))
          }
        }
        throw new Error('Lab failed: ' + lab)
      }
      const outputs = new Map()
      const files = {}
      for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.out.txt')).sort()) {
        const value = fs.readFileSync(path.join(dir, file), 'utf8').replaceAll('\r\n', '\n')
        files[file] = hash(value)
        outputs.set(path.join(root, folder, file), value)
      }
      const services = {}
      for (const name of Object.keys(config.services)) {
        const actual = stack.inspect(name)
        if (!actual) continue
        const { Running, ExitCode } = actual.State
        services[name] = { image: config.services[name].image, running: Running, exitCode: Running ? null : ExitCode }
      }
      const images = Object.fromEntries(Object.entries(stack.config.images).map(([key, { ref, id }]) => [key, { ref, id }]))
      const body = { schemaVersion: 1, lab, origin: session.origin, capturedAt: new Date(start).toISOString(),
        durationMs: Date.now() - start, command: ['bash', 'run.sh'], exitCode: run.status, images, sources, files, services }
      const record = { ...body, recordSha256: hash(JSON.stringify(body)) }
      outputs.set(path.join(root, folder, 'capture.json'), JSON.stringify(record, null, 2) + '\n')
      return outputs
    })
    publish(records)
    console.log('PASS', lab, records.size, 'files', Date.now() - start, 'ms')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

for (const lab of ids) {
  console.log('Starting', lab)
  try { await collect(lab) } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}
