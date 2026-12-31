#!/usr/bin/env node
// node tests/bench-parse.cjs [--runs 5] [--table <print.rgb>] <decoded-ai-data> ...
// Node 24 and Rust. For a quick check use tests/multilayer.ai. PDF containers
// require a separate extraction step. No I/O, decompression, UI or rendering
// is timed. Both parsers get identical bytes and an optional 17^4 RGB grid.
'use strict'
const { readFileSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const { compileFunction } = require('node:vm')
const { resolve } = require('node:path')
const assert = require('node:assert/strict')

const root = resolve(__dirname, '..')
function runLegacy(file, runs, tableFile) {
    const load = (name, fn) => compileFunction(
        readFileSync(resolve(root, 'Browser', name), 'utf8') + '\nreturn ' + fn
    )()
    const parse = load('parse.js', 'parseArtwork')
    const makePrintConverter = load('ink-table.js', 'makePrintConverter')
    const table = tableFile ? readFileSync(tableFile) : null
    const input = Uint8Array.from(readFileSync(file)).buffer

    // Same interleaved Float32 commands as the 1.x worker and Rust.
    let coords, used
    function put(...values) {
        if (used + values.length > coords.length) {
            if (coords.length >= 33554432) throw Error('too many coordinates')
            const next = new Float32Array(coords.length * 2)
            next.set(coords)
            coords = next
        }
        for (const n of values) coords[used++] = n
    }
    class PathRecord {
        constructor() { this.start = used }
        moveTo(x,y) { put(0,x,y); this.end = used }
        lineTo(x,y) { put(1,x,y); this.end = used }
        bezierCurveTo(a,b,c,d,x,y) { put(2,a,b,c,d,x,y); this.end = used }
        closePath() { put(3); this.end = used }
    }
    function once() {
        const start = performance.now()
        coords = new Float32Array(65536)
        used = 0
        const doc = parse(input, PathRecord, {
            includeGuides: true, printColor: table && makePrintConverter(table)
        })
        const time = performance.now() - start
        const count = test => doc.nodes.filter(test).length
        return {time, stats: {
            boards: doc.boards.length, layers: doc.layers.length, roots: doc.root.children.length,
            nodes: doc.nodes.length, paths: count(n => n.path), clips: count(n => n.clip),
            coordinates: used, placements: count(n => n.linked), images: doc.images.length,
            pixelBytes: doc.images.reduce((sum,n) => sum + (n.pixel?.pixels.byteLength || 0), 0),
            stories: doc.stories.length,
            glyphs: doc.stories.reduce((sum,n) => sum + n.glyphs.length, 0),
            covered: count(n => n.coveredBy != null), fineRuns: count(n => n.fineRun),
            warnings: doc.warnings.length
        }}
    }
    const cold = once(), times = [cold.time]
    for (let i = 0; i < runs; i++) {
        const warm = once()
        assert.deepEqual(warm.stats, cold.stats)
        times.push(warm.time)
    }
    return {times, stats:cold.stats}
}

function summary([cold, ...warm]) {
    const sorted = warm.toSorted((a,b) => a-b)
    const mid = Math.floor(warm.length/2)
    const median = (sorted[mid] + sorted[Math.floor((warm.length-1)/2)]) / 2
    return { cold, median, warm }
}

function benchmark(args) {
    let runs = 5, table
    const files = []
    while (args.length) {
        const arg = args.shift()
        if (arg === '--runs') runs = Number(args.shift())
        else if (arg === '--table') table = resolve(args.shift())
        else files.push(resolve(arg))
    }
    if (!files.length || !Number.isInteger(runs) || runs < 3 || runs > 51)
        throw Error('Usage: node tests/bench-parse.cjs [--runs 3..51] [--table print.rgb] decoded-ai-data ...')
    const cargo = ['run', '--quiet', '--manifest-path', resolve(root,'Engine/Cargo.toml'),
        '--release', '--locked', '--example', 'bench_parse','--']
    const execJSON = (program, argv) => JSON.parse(execFileSync(program, argv, {encoding:'utf8'}))
    const samples = files.map((file, i) => {
        const argv = [file, String(runs), ...(table ? [table] : [])]
        const rust = execJSON('cargo', [...cargo, ...argv])
        const js = execJSON(process.execPath, [__filename, '--legacy', ...argv])
        assert.deepEqual(js.stats, rust.stats, 'Document structure differs on sample ' + (i + 1))
        if (!js.stats.nodes && !js.stats.boards) throw Error('No native objects or boards. Use decoded input.')
        const legacyMs = summary(js.times), rustMs = summary(rust.times)
        return { sample:i+1, structure:rust.stats, legacyMs, rustMs, ratio:legacyMs.median/rustMs.median }
    })
    return {
        scope:'In-memory decoded AI parse, guides on, first and warm runs in fresh processes per file. No PDF, I/O, compression, serialization, rendering or UI.',
        platform:process.platform, arch:process.arch, node:process.version,
        rust:execFileSync('rustc',['--version'],{encoding:'utf8'}).trim(),
        colorGrid:!!table, runs, samples
    }
}
const args = process.argv.slice(2)
const result = args[0] === '--legacy' ? runLegacy(...args.slice(1)) : benchmark(args)
console.log(JSON.stringify(result, null, 2))
