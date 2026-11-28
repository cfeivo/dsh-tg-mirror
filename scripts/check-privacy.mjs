import { readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const files = new Set(['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'PUBLISH.md', 'SECURITY.md'])

for (const entry of packageJson.files ?? []) {
  if (typeof entry !== 'string' || entry.startsWith('!')) continue
  files.add(entry)
}

async function walk(relative) {
  const absolute = join(root, relative)
  let stat
  try { stat = await readdir(absolute, { withFileTypes: true }) } catch { return [relative] }
  const out = []
  for (const item of stat) {
    if (item.name === 'node_modules' || item.name.startsWith('.')) continue
    const child = join(relative, item.name)
    if (item.isDirectory()) out.push(...await walk(child))
    else out.push(child)
  }
  return out
}

const targets = []
for (const file of files) {
  if (/\.(png|jpe?g|gif|ico|webp)$/i.test(file)) continue
  targets.push(...await walk(file))
}

const rules = [
  { name: 'IPv4 address', re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g },
  { name: 'email address', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { name: 'absolute host path', re: /(?:^|[^A-Za-z0-9])(?:\/opt\/|\/home\/|\/root\/|\/Users\/)[^\s'"`,;)]+/g },
  { name: 'long numeric identifier', re: /\b\d{7,}\b/g },
  { name: 'WeChat iLink user id', re: /[A-Za-z0-9_-]{16,}@im\.wechat/g },
  { name: 'bot token shape', re: /\b\d{8,}:[A-Za-z0-9_-]{30,}\b/g },
]

// Explicitly published author contact (approved by the plugin author).
const allowedEmails = ['cfeivo@gmail.com']

const findings = []
for (const target of [...new Set(targets)]) {
  let text
  try { text = await readFile(join(root, target), 'utf8') } catch { continue }
  const lines = text.split('\n')
  for (const [index, rawLine] of lines.entries()) {
    const line = allowedEmails.reduce((value, email) => value.split(email).join(''), rawLine)
    for (const rule of rules) {
      rule.re.lastIndex = 0
      if (rule.re.test(line)) findings.push(`${target}:${index + 1} [${rule.name}]`)
    }
  }
}

if (findings.length > 0) {
  console.error('Privacy check failed; potential personal data found:')
  for (const finding of findings) console.error(`  - ${finding}`)
  process.exit(1)
}
console.log(`Privacy check OK (${new Set(targets).size} files scanned)`)
