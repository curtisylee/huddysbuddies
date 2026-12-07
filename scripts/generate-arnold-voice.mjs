#!/usr/bin/env node
/**
 * Records every coach line in a Magic Hour preset voice and saves the clips to
 * public/voice/, plus public/voice/manifest.json (line text -> clip file).
 * The app plays a clip when one exists and falls back to the phone's voice.
 *
 *   npm run voice:generate -- --dry-run     # count lines and estimate credits
 *   npm run voice:generate -- --sample      # record 3 typical lines to listen to first
 *   npm run voice:generate -- --limit 20    # record only the next 20 missing lines
 *   npm run voice:generate                  # record everything still missing
 *   npm run voice:generate -- --redo "1"    # re-record specific line(s)
 *
 * Needs MAGICHOUR_API_KEY in .env.local (kept out of git by *.local).
 * Already-recorded lines are skipped, so re-running only fills the gaps.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = join(ROOT, 'public', 'voice')
const MANIFEST = join(OUT_DIR, 'manifest.json')
const API = 'https://api.magichour.ai'
const CHILD_NAME = 'Hudson'
const CONCURRENCY = 3
const CREDITS_PER_CHAR = 0.1

// --- args -----------------------------------------------------------------
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const value = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const dryRun = flag('--dry-run')
const limit = value('--limit') ? Number(value('--limit')) : Infinity
const voiceName = value('--voice') ?? 'Arnold Schwarzenegger'
const redo = new Set(args.flatMap((a, i) => (args[i - 1] === '--redo' ? [a] : [])))

// --- helpers --------------------------------------------------------------
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
const numberToWords = (n) =>
  n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '')

/** What we ask the voice to say. Bare counts ("7") become "Seven!" so they're punchy, not flat. */
function promptFor(line) {
  if (/^\d+$/.test(line) && Number(line) < 100) {
    const w = numberToWords(Number(line))
    return w[0].toUpperCase() + w.slice(1) + '!'
  }
  return line
}

const estimateCredits = (line) => Math.ceil(promptFor(line).length * CREDITS_PER_CHAR)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function readApiKey() {
  if (process.env.MAGICHOUR_API_KEY) return process.env.MAGICHOUR_API_KEY.trim()
  const envFile = join(ROOT, '.env.local')
  if (!existsSync(envFile)) return null
  const m = readFileSync(envFile, 'utf8').match(/^\s*MAGICHOUR_API_KEY\s*=\s*["']?([^"'\s]+)/m)
  return m ? m[1] : null
}

function loadManifest() {
  if (!existsSync(MANIFEST)) return { voice: voiceName, clips: {} }
  return JSON.parse(readFileSync(MANIFEST, 'utf8'))
}

function saveManifest(manifest) {
  const clips = Object.fromEntries(Object.entries(manifest.clips).sort(([a], [b]) => a.localeCompare(b)))
  writeFileSync(MANIFEST, JSON.stringify({ voice: manifest.voice, clips }, null, 2) + '\n')
}

class StopAll extends Error {}

async function api(path, apiKey, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...init.headers },
  })
  const body = await res.json().catch(() => ({}))
  if (res.status === 401) throw new StopAll('Magic Hour rejected the API key (401). Check MAGICHOUR_API_KEY in .env.local.')
  if (res.status === 402) {
    const why = body.code === 'insufficient_credits'
      ? 'Out of credits for today. Claim the free daily credits on magichour.ai, then run this again — it picks up where it stopped.'
      : `Magic Hour won't run this on the current plan (${body.code ?? 402}).`
    throw new StopAll(`${why} ${body.message ?? ''}`)
  }
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> ${res.status} ${body.message ?? JSON.stringify(body)}`)
  return body
}

const isWav = (data) => data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WAVE'

/**
 * Magic Hour returns uncompressed WAV (~400 KB a line). Compress to AAC (.m4a,
 * ~10x smaller; plays on iPhone and every modern browser) with macOS's afconvert.
 * Files are named by content, so a re-recorded line gets a new name and caches refresh.
 */
function saveClip(data) {
  let out = data
  let ext = isWav(data) ? '.wav' : '.mp3'
  if (isWav(data)) {
    const dir = mkdtempSync(join(tmpdir(), 'huddy-voice-'))
    try {
      writeFileSync(join(dir, 'in.wav'), data)
      execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '64000', join(dir, 'in.wav'), join(dir, 'out.m4a')])
      out = readFileSync(join(dir, 'out.m4a'))
      ext = '.m4a'
    } catch {
      /* no afconvert (not a Mac) — keep the WAV */
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const file = createHash('sha1').update(out).digest('hex').slice(0, 12) + ext
  writeFileSync(join(OUT_DIR, file), out)
  return file
}

/** Compress clips saved before compression existed */
function compressExisting(manifest) {
  for (const [line, file] of Object.entries(manifest.clips)) {
    const path = join(OUT_DIR, file)
    if (!existsSync(path)) continue
    const data = readFileSync(path)
    if (!isWav(data)) continue
    const newFile = saveClip(data)
    if (newFile !== file) rmSync(path)
    manifest.clips[line] = newFile
  }
  saveManifest(manifest)
}

async function record(line, apiKey) {
  const prompt = promptFor(line)
  // Same line + voice => same key, so a retry within 24h never charges twice
  const idem = 'huddy-' + createHash('sha1').update(`${voiceName}|${prompt}|${redo.has(line) ? Date.now() : ''}`).digest('hex')
  const created = await api('/v1/ai-voice-generator', apiKey, {
    method: 'POST',
    headers: { 'Idempotency-Key': idem },
    body: JSON.stringify({ name: `Huddy coach: ${line.slice(0, 40)}`, style: { prompt, voice_name: voiceName } }),
  })

  const deadline = Date.now() + 5 * 60_000
  for (;;) {
    await sleep(2000)
    const p = await api(`/v1/audio-projects/${created.id}`, apiKey)
    if (p.status === 'complete') {
      const url = p.downloads?.[0]?.url
      if (!url) throw new Error('finished but has no download')
      const audio = await fetch(url)
      if (!audio.ok) throw new Error(`download failed: ${audio.status}`)
      const file = saveClip(Buffer.from(await audio.arrayBuffer()))
      return { file, credits: p.credits_charged ?? created.credits_charged ?? 0 }
    }
    if (p.status === 'error' || p.status === 'canceled') {
      throw new Error(`${p.status}: ${p.error?.message ?? 'no details'}`)
    }
    if (Date.now() > deadline) throw new Error('timed out after 5 minutes')
  }
}

// --- main -----------------------------------------------------------------
const vite = await createServer({ root: ROOT, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' })
const { allCoachLines } = await vite.ssrLoadModule('/src/lib/voiceLines.ts')
await vite.close()

const lines = allCoachLines(CHILD_NAME)
const manifest = loadManifest()
if (manifest.voice !== voiceName) {
  console.log(`Switching voice from "${manifest.voice}" to "${voiceName}" — every line will be re-recorded.`)
  manifest.voice = voiceName
  manifest.clips = {}
}
if (existsSync(OUT_DIR)) compressExisting(manifest)

// --sample: one pep talk, one exercise call and one count, to judge the voice cheaply
const sample = flag('--sample')
  ? [lines[0], lines.find((l) => l.startsWith('Time for')), '7'].filter(Boolean)
  : null
const todo = (sample ?? lines)
  .filter((l) => redo.has(l) || !manifest.clips[l] || !existsSync(join(OUT_DIR, manifest.clips[l])))
  .slice(0, limit)
const credits = todo.reduce((sum, l) => sum + estimateCredits(l), 0)

console.log(`${(sample ?? lines).length} coach lines${sample ? " (sample)" : ""}, ${todo.length} to record.`)
console.log(`Estimated cost: ~${credits} Magic Hour credits (${voiceName}).`)
if (dryRun || todo.length === 0) process.exit(0)
mkdirSync(OUT_DIR, { recursive: true })

const apiKey = readApiKey()
if (!apiKey) {
  console.error('No MAGICHOUR_API_KEY found. Add a line MAGICHOUR_API_KEY=... to .env.local in the project folder.')
  process.exit(1)
}

let done = 0
let spent = 0
const failed = []
let stop = null
const queue = [...todo]

async function worker() {
  while (queue.length && !stop) {
    const line = queue.shift()
    try {
      const { file, credits: c } = await record(line, apiKey)
      manifest.clips[line] = file
      saveManifest(manifest)
      spent += c
      done++
      console.log(`  [${done}/${todo.length}] ${line}`)
    } catch (e) {
      if (e instanceof StopAll) stop = e
      else failed.push({ line, error: e.message })
      if (!(e instanceof StopAll)) console.log(`  FAILED: ${line} — ${e.message}`)
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, worker))
saveManifest(manifest)

console.log(`\nRecorded ${done} of ${todo.length}. Credits charged: ${spent}.`)
if (failed.length) console.log(`${failed.length} failed — run the command again to retry them.`)
if (stop) {
  console.error(stop.message)
  process.exit(1)
}
