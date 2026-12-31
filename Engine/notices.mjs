// After changing Cargo.lock, run cargo fetch --locked in Engine, then
// node notices.mjs. Use --check to verify the existing distribution notice.
import {execFileSync} from 'node:child_process'
import {readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {dirname, basename, join} from 'node:path'
import {fileURLToPath} from 'node:url'

const cwd = dirname(fileURLToPath(import.meta.url))
const target = join(cwd, 'NOTICES.txt')
const {packages, workspace_members} = JSON.parse(execFileSync('cargo', [
    'metadata', '--format-version', '1', '--locked', '--offline'
], {cwd, encoding:'utf8', maxBuffer:32*1024*1024}))
const crates = packages.filter(p => !workspace_members.includes(p.id))
    .sort((a,b) => a.name === b.name ? (a.version < b.version ? -1 : 1) : a.name < b.name ? -1 : 1)
const texts = new Map()
const lines = [
    'Illustrator File Viewer',
    'Third-party notices for the Rust engine',
    '',
    'This inventory includes build dependencies and optional platform dependencies',
    'in the locked Cargo graph. License choices and additional data notices are',
    'reproduced as provided by each package. Identical texts are printed once.',
    ''
]
for (const pkg of crates) {
    const root = dirname(pkg.manifest_path)
    const files = readdirSync(root,{recursive:true}).filter(name =>
        /^(?:LICENSE|UNLICENSE|COPYRIGHT|COPYING|NOTICE|PATENTS|AUTHORS)(?:$|[-.])/i.test(basename(name))
    ).sort()
    if (!files.length || !pkg.license || pkg.license_file || !pkg.source?.startsWith('registry+'))
        throw Error('Review license metadata for ' + pkg.name)
    lines.push(pkg.name + ' ' + pkg.version + '  (' + pkg.license + ')')
    if (pkg.repository?.startsWith('https://')) lines.push('    ' + pkg.repository)
    for (const file of files) {
        const body = readFileSync(join(root,file),'utf8').replace(/\r\n?/g,'\n')
            .replace(/[ \t]+$/gm,'').replace(/^\n+/,'').trimEnd()
        if (!body || body.includes('\0') || body.includes('\uFFFD'))
            throw Error('Review notice encoding for ' + pkg.name)
        if (!texts.has(body)) texts.set(body,texts.size + 1)
        lines.push('    [' + texts.get(body) + '] ' + basename(file))
    }
    lines.push('')
}
for (const [body,id] of texts) lines.push('='.repeat(72), '[' + id + ']', '', body, '')
const notice = lines.join('\n')
if (process.argv.includes('--check')) {
    if (readFileSync(target,'utf8') !== notice) throw Error('Run node Engine/notices.mjs to refresh Rust notices')
} else {
    writeFileSync(target,notice)
}
console.log(crates.length + ' packages, ' + texts.size + ' distinct notices')
