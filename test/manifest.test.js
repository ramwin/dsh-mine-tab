import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply as hostApply, name as hostName } from '../lib/index.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'))

test('manifest declares a bundle patch, client entry, locales, icon, and files', () => {
  const pkg = readJson('package.json')
  assert.equal(pkg.name, 'dsh-mine-tab')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.exports['.'], './lib/index.js')
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'))
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-session'))
  for (const file of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'locale/zh.json', 'locale/en.json', 'README.md', 'icon.svg', 'LICENSE']) {
    assert.ok(existsSync(join(root, file)), `${file} exists`)
    assert.ok(pkg.files.some(pattern => pattern === file || (pattern.endsWith('/*.json') && file.startsWith('locale/') && file.endsWith('.json'))), `${file} is packaged`)
  }
})

test('patch inserts one plugin row with a unique id', () => {
  const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /- insert:/)
  assert.match(patch, /id: mine-tab/)
  assert.match(patch, /name: 'dsh-mine-tab'/)
})

test('host half exports apply and a matching name', () => {
  assert.equal(hostName, 'mine-tab')
  assert.equal(typeof hostApply, 'function')
  assert.doesNotThrow(() => hostApply())
})

test('locale metadata is localized, non-empty, and there are no unused detail paths', () => {
  for (const locale of ['zh', 'en']) {
    const data = readJson(`locale/${locale}.json`)
    assert.ok(data.meta.title.length > 0)
    assert.ok(data.meta.description.length > 0)
    assert.equal(data.meta.detail, undefined)
  }
  assert.match(readJson('locale/zh.json').meta.title, /我的/)
  assert.match(readJson('locale/en.json').meta.title, /Mine/i)
})

test('icon is a self-contained 36px SVG under the size limit', () => {
  const icon = readFileSync(join(root, 'icon.svg'), 'utf8')
  assert.ok(statSync(join(root, 'icon.svg')).size <= 256 * 1024)
  assert.match(icon, /<svg\b[^>]*width="36"[^>]*height="36"[^>]*viewBox="0 0 36 36"/)
  assert.doesNotMatch(icon, /<(script|style|text|image|foreignObject)\b/)
  assert.doesNotMatch(icon, /\son\w+=/)
})

test('dictionary keys stay aligned and every t() key exists in both languages', async () => {
  const { readFileSync: read } = await import('node:fs')
  const source = read(join(root, 'lib', 'client.js'), 'utf8')
  const zhBlock = source.match(/const ZH = \{([\s\S]*?)\};/)
  const enBlock = source.match(/const EN = \{([\s\S]*?)\};/)
  assert.ok(zhBlock && enBlock)
  const keyOf = (block) => [...block.matchAll(/^\s*(?:'([^']+)'|([a-zA-Z]+)):\s*'/gm)].map(match => match[1] ?? match[2])
  const zhKeys = keyOf(zhBlock[1])
  const enKeys = keyOf(enBlock[1])
  assert.deepEqual(zhKeys, enKeys)
  for (const key of ['view.mine', 'summary', 'loadEarlier', 'empty.title', 'empty.hint', 'badge.user', 'badge.choice', 'answer.skipped']) {
    assert.ok(zhKeys.includes(key), `zh has ${key}`)
  }
  const used = new Set([...source.matchAll(/\bt\(\s*'([^']+)'/g)].map(match => match[1]))
  for (const key of used) assert.ok(zhKeys.includes(key), `dictionary covers t('${key}')`)
})
