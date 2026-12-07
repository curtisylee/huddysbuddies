/**
 * Plays the pre-recorded coach clips in public/voice/ (made by
 * scripts/generate-arnold-voice.mjs) through Web Audio. speech.ts asks here
 * first and falls back to the phone's built-in voice when a line has no clip.
 */

type Manifest = { voice: string; clips: Record<string, string> }

let clips: Record<string, string> | null = null
let manifestRequested = false
let ctx: AudioContext | null = null

const bytesCache = new Map<string, Promise<ArrayBuffer>>() // file -> encoded mp3
const shortClips = new Map<string, AudioBuffer>() // decoded counts, kept for instant replay

// Clips play one after another, like the speech queue they replace
let chain: Promise<void> = Promise.resolve()
let generation = 0
let playing: AudioBufferSourceNode[] = []
let queueEnd = 0

const isCount = (text: string) => /^\d+$/.test(text) || /starting in \d+$/.test(text)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Load the clip list once; counts are prefetched since they need to play instantly. */
export function loadClipManifest(): void {
  if (manifestRequested || typeof fetch === 'undefined') return
  manifestRequested = true
  fetch('/voice/manifest.json')
    .then((r) => (r.ok ? (r.json() as Promise<Manifest>) : null))
    .then((m) => {
      if (!m?.clips) return
      clips = m.clips
      for (const [text, file] of Object.entries(m.clips)) {
        if (isCount(text)) void fetchBytes(file).catch(() => {})
      }
    })
    .catch(() => {
      /* no clips — the phone voice is used */
    })
}

function fetchBytes(file: string): Promise<ArrayBuffer> {
  let p = bytesCache.get(file)
  if (!p) {
    p = fetch(`/voice/${file}`).then((r) => {
      if (!r.ok) throw new Error(`clip ${file}: ${r.status}`)
      return r.arrayBuffer()
    })
    p.catch(() => bytesCache.delete(file))
    bytesCache.set(file, p)
  }
  return p
}

function audioContext(): AudioContext | null {
  if (!ctx) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AC) return null
    ctx = new AC()
  }
  // Works inside a tap; iOS ignores it otherwise, which playClip handles
  if (ctx.state !== 'running') void ctx.resume().catch(() => {})
  return ctx
}

/** Recorded voices carry dead air at both ends — cut it so counts keep pace. */
function trimSilence(ac: AudioContext, buf: AudioBuffer): AudioBuffer {
  const threshold = 0.01
  const pad = Math.floor(buf.sampleRate * 0.03)
  let first = buf.length
  let last = 0
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const data = buf.getChannelData(c)
    for (let i = 0; i < data.length; i++) if (Math.abs(data[i]!) > threshold) { first = Math.min(first, i); break }
    for (let i = data.length - 1; i >= 0; i--) if (Math.abs(data[i]!) > threshold) { last = Math.max(last, i); break }
  }
  if (first >= last) return buf
  const start = Math.max(0, first - pad)
  const end = Math.min(buf.length, last + pad)
  if (start === 0 && end === buf.length) return buf
  const out = ac.createBuffer(buf.numberOfChannels, end - start, buf.sampleRate)
  for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(buf.getChannelData(c).subarray(start, end), c)
  return out
}

async function decode(ac: AudioContext, file: string): Promise<AudioBuffer> {
  const cached = shortClips.get(file)
  if (cached) return cached
  const bytes = await fetchBytes(file)
  // decodeAudioData takes ownership of the buffer, so hand it a copy
  const buf = trimSilence(ac, await ac.decodeAudioData(bytes.slice(0)))
  if (buf.duration < 1.5) shortClips.set(file, buf)
  return buf
}

export function stopClips(): void {
  generation++
  for (const s of playing) {
    try {
      s.stop()
    } catch {
      /* already stopped */
    }
  }
  playing = []
  queueEnd = 0
  chain = Promise.resolve()
}

/**
 * Queue the recorded clip for `text`. Returns false when there is no clip, so
 * the caller can use the phone voice instead. If the clip can't play after all
 * (download failed, audio locked), `fallback` is called.
 */
export function playClip(text: string, cancel: boolean, fallback: () => void): boolean {
  const file = clips?.[text]
  if (!file || typeof window === 'undefined') return false
  const ac = audioContext()
  if (!ac) return false
  if (cancel) stopClips()

  const gen = generation
  const loading = decode(ac, file) // start now so it overlaps whatever is playing
  loading.catch(() => {})

  chain = chain.then(async () => {
    if (gen !== generation) return
    let buf: AudioBuffer
    try {
      buf = await loading
      if (ac.state !== 'running') await Promise.race([ac.resume(), sleep(300)])
    } catch {
      if (gen === generation) fallback()
      return
    }
    if (gen !== generation) return
    if (ac.state !== 'running') {
      fallback() // audio still locked (no tap yet) — the phone voice may get through
      return
    }
    const src = ac.createBufferSource()
    src.buffer = buf
    // Counts that fall behind fast reps speed up a little to catch up
    const backlog = Math.max(0, queueEnd - ac.currentTime)
    if (!cancel && backlog > 0.2) src.playbackRate.value = Math.min(1.3, 1 + backlog / 2)
    src.connect(ac.destination)
    const at = Math.max(ac.currentTime, queueEnd)
    src.start(at)
    queueEnd = at + buf.duration / src.playbackRate.value
    playing.push(src)
    src.onended = () => {
      playing = playing.filter((s) => s !== src)
    }
  })
  return true
}
