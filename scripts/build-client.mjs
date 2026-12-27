/**
 * Wrap the browser-half source body in DSH's lazy-CJS client factory.
 * The client bundle is plain JavaScript; no third-party build tool is needed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const source = readFileSync(resolve(root, 'src/client/index.js'), 'utf8')
const output = resolve(root, 'lib/client.js')

const banner = `window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory: (require) => {\n`
  + 'var module = { exports: {} }; var exports = module.exports;\n'
const footer = '\nreturn module.exports; } });\n'

mkdirSync(dirname(output), { recursive: true })
writeFileSync(output, banner + source + footer)
console.log(`Built ${manifest.name}@${manifest.version} client bundle -> ${output}`)
