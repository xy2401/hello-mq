#!/usr/bin/env node
// hello-mq 文档、导航、实验编排与脚本的静态检查。
// 由 npm run check:project 调用；失败以退出码 1 结束并列出全部问题。

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Ajv from 'ajv'
import addFormats from 'ajv-formats'
import YAML from 'yaml'
import { createMarkdownRenderer } from 'vitepress'
import { nav, sidebar } from '../docs/.vitepress/nav.mjs'
import { verifyLab } from './lab-evidence.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DOCS = path.join(ROOT, 'docs')

const failures = []
function ok(msg) {
  console.log(`[check] ${msg}`)
}
function fail(msg) {
  failures.push(msg)
  console.error(`[check] FAIL: ${msg}`)
}

function walk(dir, filter, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (['node_modules', '.vitepress', 'dist', 'target', '.git', '.lab'].includes(entry.name)) continue
      walk(full, filter, out)
    } else if (filter(full)) {
      out.push(full)
    }
  }
  return out
}

function linkToFile(baseDir, link) {
  if (link.startsWith('http://') || link.startsWith('https://') || link.startsWith('#') || link.startsWith('mailto:')) {
    return null
  }
  const clean = link.split(/[?#]/)[0]
  if (!clean) return null
  if (clean.startsWith('/')) {
    const p = path.join(DOCS, clean)
    if (clean.endsWith('/')) return path.join(p, 'index.md')
    if (fs.existsSync(path.join(DOCS, `${clean}.md`))) return path.join(DOCS, `${clean}.md`)
    if (fs.existsSync(path.join(DOCS, clean, 'index.md'))) return path.join(DOCS, clean, 'index.md')
    return fs.existsSync(p) ? p : path.join(DOCS, `${clean}.md`)
  }
  const relative = path.resolve(baseDir, clean)
  if (fs.existsSync(relative)) return relative
  if (fs.existsSync(`${relative}.md`)) return `${relative}.md`
  if (fs.existsSync(path.join(relative, 'index.md'))) return path.join(relative, 'index.md')
  return relative
}

const knownPages = new Set(walk(DOCS, (file) => file.endsWith('.md')))

function targetExists(target) {
  if (target.startsWith(DOCS + path.sep) && target.endsWith('.md')) return knownPages.has(target)
  return fs.existsSync(target)
}

async function checkMarkdownLinks() {
  const mdFiles = [path.join(ROOT, 'README.md'), ...knownPages]
  const anchors = new Map()
  const renderer = await createMarkdownRenderer(DOCS, { highlight: () => '' }, '/')
  let checked = 0
  let fragments = 0
  for (const file of mdFiles) {
    const baseDir = path.dirname(file)
    const text = fs.readFileSync(file, 'utf8')
    const linkRe = /\[[^\]]*\]\(([^)\s]+)\)/g
    for (const m of text.matchAll(linkRe)) {
      const [url, fragment] = m[1].split('#')
      const target = url ? linkToFile(baseDir, url) : file
      if (!target) continue
      checked += 1
      if (!targetExists(target)) {
        fail(`broken link in ${path.relative(ROOT, file)}: ${m[1]}`)
        continue
      }
      if (fragment && knownPages.has(target)) {
        if (!anchors.has(target)) {
          const html = renderer.render(fs.readFileSync(target, 'utf8'))
          anchors.set(target, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1])))
        }
        fragments += 1
        if (!anchors.get(target).has(decodeURIComponent(fragment))) {
          fail(`broken anchor in ${path.relative(ROOT, file)}: ${m[1]}`)
        }
      }
    }
  }
  ok(`markdown links checked (${checked}, including ${fragments} anchors)`)
}

function collectNavLinks() {
  const links = []
  const visit = (items) => {
    for (const item of items ?? []) {
      if (item.link) links.push(item.link)
      if (item.items) visit(item.items)
    }
  }
  visit(nav)
  for (const section of Object.values(sidebar)) visit(section)
  return links
}

function checkNavLinks() {
  for (const link of collectNavLinks()) {
    const target = linkToFile(DOCS, link)
    if (!target || !targetExists(target)) fail(`nav/sidebar link missing: ${link}`)
  }
  ok('nav/sidebar links exist')
}

function checkEnvVersions() {
  const file = path.join(ROOT, '.env.versions')
  const text = fs.readFileSync(file, 'utf8')
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx < 0) continue
    const [key, value] = [trimmed.slice(0, idx), trimmed.slice(idx + 1)]
    if (!key.endsWith('_IMAGE')) continue
    if (/(^|:|-)latest($|[,@])/.test(value) || /:edge|:nightly/.test(value)) {
      fail(`.env.versions floating tag: ${key}`)
    }
    if (!value.includes('@sha256:')) {
      fail(`.env.versions missing digest: ${key}`)
    }
  }
  ok('.env.versions pinned with tag+digest')
}

function checkComposeFiles() {
  const files = walk(path.join(ROOT, 'demos'), (f) => f.endsWith('docker-compose.yml'))
  const playgroundManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'demos', 'playground-scenarios.json'), 'utf8'))
  const playgroundComposeFiles = new Set(playgroundManifest.map((entry) => path.join(ROOT, 'demos', entry.product, entry.id, 'docker-compose.yml')))
  if (files.length === 0) fail('no demos/*/*/docker-compose.yml found')
  for (const file of files) {
    let doc
    try {
      doc = YAML.parse(fs.readFileSync(file, 'utf8'))
    } catch (err) {
      fail(`compose file not parseable: ${path.relative(ROOT, file)} (${err.message})`)
      continue
    }
    const services = Object.keys(doc.services ?? {})
    const baseVolumes = doc['x-java-base']?.volumes ?? []
    if (new Set(services).size !== services.length) fail(`duplicate service names in ${file}`)
    for (const [name, service] of Object.entries(doc.services ?? {})) {
      for (const port of service.ports ?? []) {
        const p = String(port)
        if (!p.startsWith('127.0.0.1')) {
          fail(`service ${name} in ${path.relative(ROOT, file)} exposes non-localhost port: ${p}`)
        }
        if (playgroundComposeFiles.has(file)) fail(`parallel playground scenario publishes unnecessary host port: ${path.relative(ROOT, file)} (${p})`)
      }
      if (typeof service.image === 'string' && /(^|:)latest($|@)/.test(service.image)) {
        fail(`service ${name} uses latest image`)
      }
      const command = Array.isArray(service.command) ? service.command.map(String) : [String(service.command ?? '')]
      if (playgroundComposeFiles.has(file) && command.includes('consume')) {
        const volumes = service.volumes ?? baseVolumes
        if (!volumes.some((volume) => String(volume).includes(':/replay-gate'))) {
          fail(`replay consumer ${name} misses /replay-gate mount: ${path.relative(ROOT, file)}`)
        }
      }
    }
  }
  ok(`compose files parse; playground scenarios publish no host ports (${files.length})`)
}

function checkContractsAndFixtures() {
  const ajv = new Ajv({ allErrors: true })
  addFormats(ajv)
  const schemaPath = path.join(ROOT, 'demos', 'shared', 'contracts', 'order-created.v1.schema.json')
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))
  const validate = ajv.compile(schema)

  const fixturesDir = path.join(ROOT, 'demos', 'shared', 'fixtures')
  const orderFixtures = fs.readdirSync(fixturesDir).filter((f) => f.startsWith('order-') && f.endsWith('.json'))
  if (orderFixtures.length === 0) fail('no order fixtures found')
  for (const f of orderFixtures) {
    const data = JSON.parse(fs.readFileSync(path.join(fixturesDir, f), 'utf8'))
    if (!validate(data)) fail(`fixture ${f} violates schema: ${ajv.errorsText(validate.errors)}`)
  }
  const poison = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'poison-message.json'), 'utf8'))
  if (validate(poison)) fail('poison-message.json unexpectedly passes schema (it must stay business-invalid)')
  ok(`contracts: schema compiles, ${orderFixtures.length} fixtures valid, poison fixture intentionally invalid`)
}

function checkForbiddenFiles() {
  const res = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
  if (res.status !== 0) {
    ok('git ls-files unavailable; skipped forbidden-file check')
    return
  }
  const forbidden = /\.(class|jar|db)$/
  for (const f of res.stdout.split('\n')) {
    if (!f) continue
    if (forbidden.test(f)) fail(`forbidden file tracked by git: ${f}`)
    if (f === '.env') fail('.env must never be committed')
  }
  ok('no forbidden build artifacts/secrets tracked')
}

function checkProductTemplates() {
  const requiredPages = ['index.md', 'install.md', 'cli.md', 'quick-start.md', 'concepts.md', 'routing.md', 'reliability.md', 'storage-ha.md', 'operations.md', 'pitfalls.md', 'docker-tooling.md']
  const productsDir = path.join(DOCS, 'products')
  const products = fs.readdirSync(productsDir, { withFileTypes: true }).filter(entry => entry.isDirectory())
  if (!products.length) fail('docs/products has no product directories')
  for (const { name: product } of products) {
    const dir = path.join(productsDir, product)
    const files = new Set(fs.readdirSync(dir))
    for (const page of requiredPages) {
      if (!files.has(page)) fail(`products/${product}/ missing template page: ${page}`)
    }
  }
  ok(`product template pages checked (${products.length} products)`)
}

function checkSourcesCheckedAt() {
  const file = path.join(DOCS, 'reference', 'sources.md')
  const text = fs.readFileSync(file, 'utf8')
  const rows = text.split('\n').filter((l) => l.startsWith('|') && l.includes('http'))
  if (rows.length === 0) fail('sources.md has no entries')
  for (const row of rows) {
    if (!/checkedAt|\d{4}-\d{2}-\d{2}/.test(row)) fail(`sources.md entry missing checkedAt date: ${row.slice(0, 60)}...`)
  }
  ok(`sources.md entries carry checkedAt dates (${rows.length})`)
}

function checkScriptSyntax() {
  const scripts = walk(path.join(ROOT, 'scripts'), (f) => f.endsWith('.js'))
  for (const s of scripts) {
    const res = spawnSync('node', ['--check', s], { encoding: 'utf8' })
    if (res.status !== 0) fail(`script syntax error: ${path.relative(ROOT, s)}\n${res.stderr}`)
  }
  ok(`script syntax OK (${scripts.length})`)
}

function checkDemoBuildEntry() {
  const common = fs.readFileSync(path.join(ROOT, 'demos', 'shared', 'run-common.sh'), 'utf8')
  if (!common.includes('mvn -B -f "$LAB_DIR/../../pom.xml"')) {
    fail('ensure_jar must resolve demos/pom.xml from LAB_DIR instead of the caller working directory')
  }
  if (/cd\s+"\$LAB_DIR\/\.\.\/\.\."[^\n]*mvn[^\n]*-f\s+demos\/pom\.xml/.test(common)) {
    fail('ensure_jar resolves demos/demos/pom.xml after entering demos/')
  }
  ok('demo Maven entry resolves from LAB_DIR')
}

function checkCrashRecoveryPhases() {
  for (const product of ['rabbitmq', 'redis-streams']) {
    const file = path.join(ROOT, 'demos', product, 'consumer-crash', 'run.sh')
    const text = fs.readFileSync(file, 'utf8')
    if (/^compose up -d\s*$/m.test(text)) {
      fail(`${product}/consumer-crash must not restart all services during recovery`)
    }
    if (!text.includes('compose up -d --no-deps consumer-run2')) {
      fail(`${product}/consumer-crash recovery must start only consumer-run2`)
    }
    if (!text.includes('compose up -d --no-deps inspect-db')) {
      fail(`${product}/consumer-crash inspection must not restart consumer-run1`)
    }
  }
  ok('crash recovery phases do not restart the crashed consumer')
}

function checkLabTimeouts() {
  const common = fs.readFileSync(path.join(ROOT, 'demos', 'shared', 'run-common.sh'), 'utf8')
  const collector = fs.readFileSync(path.join(ROOT, 'scripts', 'collect-playground.js'), 'utf8')
  const smoke = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'smoke-labs.yml'), 'utf8')
  if (!common.includes('HELLO_MQ_COMPOSE_TIMEOUT_SECONDS') || !common.includes('timeout --signal=TERM --kill-after=30s')) {
    fail('run-common.sh must bound every Docker Compose command')
  }
  if (!collector.includes('HELLO_MQ_SCENARIO_TIMEOUT_SECONDS') || !collector.includes('captureTimeoutDiagnostics')) {
    fail('playground collector must enforce a scenario timeout and preserve diagnostics')
  }
  if (!smoke.includes('timeout --signal=TERM --kill-after=45s 660s bash')
    || !smoke.includes('timeout --signal=TERM --kill-after=45s 1260s npm run collect:playground')) {
    fail('smoke workflow must bound each lab independently')
  }
  if (!common.includes('capture_failure_diagnostics') || !common.includes('failure-compose.out.txt')) {
    fail('failed labs must preserve bounded Docker Compose diagnostics before cleanup')
  }
  if (!smoke.includes('publish-evidence:')
    || !smoke.includes('needs: evidence-labs')
    || !smoke.includes('npm run check:playground')
    || !smoke.includes('git push origin HEAD:main')
    || !smoke.includes('refresh MQ playground evidence [skip ci]')) {
    fail('verified replay evidence must be checked and committed directly to main')
  }
  if (!common.includes('wait_healthy()') || !common.includes('Waiting for %s health')) {
    fail('run-common.sh must report bounded healthcheck progress for long-running services')
  }
  for (const script of walk(path.join(ROOT, 'demos'), (file) => file.endsWith('run.sh'))) {
    const text = fs.readFileSync(script, 'utf8')
    if (/^compose wait (rabbitmq|proxy)(?:\s|$)/m.test(text)) {
      fail(`${path.relative(ROOT, script)} waits for a long-running service to exit; use wait_healthy`)
    }
  }
  ok('lab, Compose and collector timeouts are enforced')
}

function checkScenarioStability() {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')
  for (const lab of ['core-pubsub', 'jetstream-replay']) {
    const compose = read(`demos/nats/${lab}/docker-compose.yml`)
    const script = read(`demos/nats/${lab}/run.sh`)
    if (compose.includes('healthcheck:')
      || !compose.includes('condition: service_started')
      || !script.includes('wait_http_ready http://127.0.0.1:8222/healthz nats')) {
      fail(`nats/${lab} must use host-side readiness for the distroless image`)
    }
  }
  const natsCoreRun = read('demos/nats/core-pubsub/run.sh')
  if (!natsCoreRun.includes('compose up -d --no-deps consumer')
    || /^compose up -d consumer$/m.test(natsCoreRun)) {
    fail('NATS core consumer must not restart the completed producer-lost dependency')
  }

  if (!read('demos/pulsar/redelivery-replay/run.sh').includes('compose up -d --no-deps consumer-replay')) {
    fail('Pulsar replay must not restart producer dependencies after resetting the cursor')
  }
  const subscriptions = read('demos/pulsar/subscriptions/docker-compose.yml')
  const subscriptionsRun = read('demos/pulsar/subscriptions/run.sh')
  if (!subscriptions.includes('--consumer=a-primary')
    || !subscriptions.includes('--consumer=b-replica')
    || (subscriptions.match(/--priority=0/g) ?? []).length !== 1
    || (subscriptions.match(/--priority=1/g) ?? []).length < 2
    || !subscriptionsRun.includes('create-partitioned-topic')
    || !subscriptionsRun.includes('--partitions 1')) {
    fail('Pulsar failover must use a single partition and explicit primary/replica priorities')
  }

  for (const compose of [
    'demos/artemis/basic/docker-compose.yml',
    'demos/artemis/retry-dlq/docker-compose.yml',
    'demos/artemis/docker/docker-compose.yml',
  ]) {
    if (!read(compose).includes('/var/lib/artemis-instance/etc-override/broker.xml:ro')) {
      fail(`${compose} must mount the Artemis override at the official image path`)
    }
  }
  for (const script of ['demos/artemis/basic/run.sh', 'demos/artemis/retry-dlq/run.sh']) {
    const text = read(script)
    if (!text.includes('brokerNioJournal') || !text.includes('brokerOrdersDlq')) {
      fail(`${script} must verify that the custom NIO and orders-dlq configuration was loaded`)
    }
  }
  const artemisBroker = read('demos/artemis/broker.xml')
  if (!artemisBroker.includes('<redelivery-delay-multiplier>1.0</redelivery-delay-multiplier>')
    || artemisBroker.includes('<redelivery-multiplier>')) {
    fail('Artemis broker.xml must use the schema-valid redelivery-delay-multiplier element')
  }
  for (const permission of [
    'createNonDurableQueue', 'deleteNonDurableQueue', 'createDurableQueue', 'deleteDurableQueue',
    'createAddress', 'deleteAddress', 'send', 'consume', 'browse', 'manage',
  ]) {
    if (!artemisBroker.includes(`<permission type="${permission}" roles="amq"/>`)) {
      fail(`Artemis amq role is missing ${permission} permission`)
    }
  }

  const replayGate = read('demos/shared/src/main/java/com/hellomq/shared/ReplayGate.java')
  const collector = read('scripts/collect-playground.js')
  if (!replayGate.includes('System.getenv().getOrDefault("HOSTNAME", "local")')
    || !replayGate.includes('ProcessHandle.current().pid()')) {
    fail('ReplayGate token must include container identity and process identity')
  }
  if (!collector.includes("fs.rmSync(path.join(gate, name), { force: true })")) {
    fail('collector must delete a reached gate after releasing it')
  }

  const kafkaProducer = read('demos/kafka/src/main/java/com/hellomq/kafka/Producer.java')
  if (!kafkaProducer.includes('ThreadLocalRandom.current()') || kafkaProducer.includes('RandomGenerator.getDefault()')) {
    fail('Kafka trace IDs must use ThreadLocalRandom supported by the slim JRE')
  }
  const kafkaConsumer = read('demos/kafka/src/main/java/com/hellomq/kafka/Consumer.java')
  if (!kafkaConsumer.includes('lastCompletedAt = System.currentTimeMillis();')
    || !kafkaConsumer.includes('idleExpired(received, lastCompletedAt')) {
    fail('Kafka idle timeout must start after gated message processing completes')
  }

  const workflow = YAML.parse(read('.github/workflows/smoke-labs.yml'))
  const manualWorkflow = YAML.parse(read('.github/workflows/collect-playground-evidence.yml'))
  const evidenceJobs = workflow.jobs?.['evidence-labs']?.strategy?.matrix?.include ?? []
  const smokeJobs = workflow.jobs?.['smoke-labs']?.strategy?.matrix?.include ?? []
  if (evidenceJobs.length !== 9) fail(`evidence-labs must contain 9 collectors, found ${evidenceJobs.length}`)
  const jobIds = (jobs) => jobs.map((job) => `${job.product}/${job.lab}`).sort()
  const expectedEvidence = [
    'rabbitmq/routing', 'rabbitmq/consumer-crash', 'rabbitmq/retry-dlq', 'rabbitmq/backlog-recovery',
    'kafka/basic', 'kafka/consumer-group', 'kafka/ordering-replay', 'kafka/idempotence-transaction',
    'redis-streams/consumer-crash',
  ].sort()
  // Each business lab belongs to either the replay manifest or the smoke matrix.
  // Product CLI probes live in a separate docker/ directory.
  const replay = new Set(JSON.parse(read('demos/playground-scenarios.json')).map(({ product, id }) => `${product}/${id}`))
  const demosDir = path.join(ROOT, 'demos')
  const expectedSmoke = walk(demosDir, file => path.basename(file) === 'docker-compose.yml')
    .map(file => path.relative(demosDir, path.dirname(file)).split(path.sep).join('/'))
    .filter(id => !id.endsWith('/docker') && !replay.has(id)).sort()
  for (const id of expectedSmoke) {
    if (fs.existsSync(path.join(demosDir, id, 'capture.json'))) {
      try { verifyLab(ROOT, id) } catch (error) { fail(id + ': ' + error.message) }
    }
    const script = path.join(demosDir, id, 'run.sh')
    if (!fs.existsSync(script) || !/^finish\s*$/m.test(fs.readFileSync(script, 'utf8'))) {
      fail(`${id} needs a run.sh entry that finalizes its smoke assertions`)
    }
  }
  if (JSON.stringify(jobIds(evidenceJobs)) !== JSON.stringify(expectedEvidence)) {
    fail('evidence-labs matrix does not match the 9 required collectors')
  }
  if (JSON.stringify(jobIds(smokeJobs)) !== JSON.stringify(expectedSmoke)) {
    fail(`smoke-labs must run each non-replay lab exactly once. Expected ${expectedSmoke.join(', ')}`)
  }
  if (workflow.jobs?.['publish-evidence']?.needs !== 'evidence-labs') {
    fail('publish-evidence must depend only on evidence-labs')
  }
  if (workflow.jobs?.['publish-evidence']?.concurrency?.group !== 'playground-evidence-main') {
    fail('publish-evidence must share the playground-evidence-main concurrency group')
  }
  if (manualWorkflow.concurrency?.group !== 'playground-evidence-main'
    || !read('.github/workflows/collect-playground-evidence.yml').includes('[skip ci]')) {
    fail('manual collection must share the main-write concurrency group and skip recursive CI')
  }
  const diagnosticsNeeds = workflow.jobs?.diagnostics?.needs ?? []
  if (!diagnosticsNeeds.includes('evidence-labs') || !diagnosticsNeeds.includes('smoke-labs')) {
    fail('diagnostics must aggregate evidence and smoke matrices')
  }
  if (read('.github/workflows/smoke-labs.yml').includes('-printf --')) {
    fail('diagnostic find command passes an invalid -- argument after -printf')
  }
  ok('replay gates, broker scenarios and split CI workflow are structurally stable')
}

await checkMarkdownLinks()
checkNavLinks()
checkEnvVersions()
checkComposeFiles()
checkContractsAndFixtures()
checkForbiddenFiles()
checkProductTemplates()
checkSourcesCheckedAt()
checkScriptSyntax()
checkDemoBuildEntry()
checkCrashRecoveryPhases()
checkLabTimeouts()
checkScenarioStability()

if (failures.length > 0) {
  console.error(`\n[check] ${failures.length} problem(s) found`)
  process.exit(1)
}
console.log('\n[check] all checks passed')
