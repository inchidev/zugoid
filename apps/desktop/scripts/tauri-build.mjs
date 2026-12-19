import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
execFileSync('tauri', ['build', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' })
