import fs from 'node:fs'
import path from 'node:path'
import type { ReplayCatalogEntry, ReplayManifestEntry, ReplayScenario } from './replay'
import { readEvidenceText, REPOSITORY_ROOT } from './evidence-files'

declare const data: ReplayCatalogEntry[]
export { data }

export default {
  watch: ['../../../../demos/playground-scenarios.json', '../../../../demos/*/*/replay.json'],
  load(): ReplayCatalogEntry[] {
    const manifestFile = path.join(REPOSITORY_ROOT, 'demos', 'playground-scenarios.json')
    const manifest = JSON.parse(readEvidenceText(manifestFile)) as ReplayManifestEntry[]

    return manifest.map((entry) => {
      const replayFile = path.join(REPOSITORY_ROOT, 'demos', entry.product, entry.id, 'replay.json')
      if (!fs.existsSync(replayFile)) return { ...entry, evidenceStatus: 'pending' }
      try {
        const scenario = JSON.parse(readEvidenceText(replayFile)) as ReplayScenario
        if (scenario.schemaVersion !== 1 || scenario.product !== entry.product || scenario.id !== entry.id) {
          throw new Error('回放数据格式或场景与目录不匹配。')
        }
        return { ...entry, evidenceStatus: scenario.evidenceStatus, scenario }
      } catch (error) {
        return {
          ...entry,
          evidenceStatus: 'failed',
          problem: error instanceof Error ? error.message : String(error),
        }
      }
    })
  },
}
