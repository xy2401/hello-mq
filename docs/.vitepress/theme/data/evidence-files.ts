import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')

export function readEvidenceText(file: string) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n')
}
