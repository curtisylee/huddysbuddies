import { loadClipManifest, playClip, stopClips } from './voiceClips'

let warned = false
let cachedVoice: SpeechSynthesisVoice | null = null
// Set when the preferred voice fails on this device (e.g. removed by an iOS
// update) — from then on we let the system pick its default voice.
let useSystemVoice = false

// Errors that mean the chosen voice can't speak, as opposed to our own cancel()
const VOICE_FAILURES = new Set(['voice-unavailable', 'synthesis-failed', 'synthesis-unavailable', 'language-unavailable'])

type AudioSessionNavigator = Navigator & { audioSession?: { type: string } }

/**
 * iOS treats web audio as "ambient" by default, which the ring/silent switch
 * mutes — the coach goes quiet whenever the phone is on silent. Asking for
 * "playback" makes it behave like a media app (iOS 17+; no-op elsewhere).
 */
function requestMediaAudio(): void {
  const session = (navigator as AudioSessionNavigator).audioSession
  if (!session || session.type === 'playback') return
  try {
    session.type = 'playback'
  } catch {
    /* unsupported */
  }
}

function pickVoice(): SpeechSynthesisVoice | null {
  if (useSystemVoice) return null
  if (cachedVoice) return cachedVoice

  const voices = window.speechSynthesis.getVoices()
  if (!voices.length) return null

  // Prefer a deep male English voice — closest to a commanding, natural tone
  const deepMale =
    voices.find((v) => /Daniel/i.test(v.name) && v.lang.startsWith('en')) ??      // macOS/iOS deep British male
    voices.find((v) => /Alex/i.test(v.name) && v.lang.startsWith('en')) ??         // macOS deep American male
    voices.find((v) => /Aaron/i.test(v.name) && v.lang.startsWith('en')) ??        // macOS male
    voices.find((v) => /Thomas/i.test(v.name) && v.lang.startsWith('en')) ??       // macOS male
    voices.find((v) => /Google UK English Male/i.test(v.name)) ??                  // Chrome deep male
    voices.find((v) => /Male/i.test(v.name) && v.lang.startsWith('en')) ??         // any English male
    voices.find((v) => v.lang.startsWith('en'))

  if (deepMale) cachedVoice = deepMale
  return cachedVoice
}

export function cancelSpeech(): void {
  if (typeof window === 'undefined') return
  stopClips()
  window.speechSynthesis?.cancel()
}

function makeUtterance(text: string, voice: SpeechSynthesisVoice | null): SpeechSynthesisUtterance {
  const u = new SpeechSynthesisUtterance(text)
  u.rate = 0.95
  u.pitch = 0.85
  if (voice) u.voice = voice
  return u
}

/** The phone's built-in voice — used for any line without a recorded clip */
function speakWithPhoneVoice(text: string, cancel: boolean): void {
  const synth = window.speechSynthesis
  if (!synth) return
  try {
    if (cancel) synth.cancel()
    // iOS can leave the synth paused after an interruption (call, Siri, other
    // app audio); everything queued behind it would stay silent.
    if (synth.paused) synth.resume()
    const voice = pickVoice()
    const u = makeUtterance(text, voice)
    if (voice) {
      u.onerror = (e) => {
        if (!VOICE_FAILURES.has(e.error)) return
        useSystemVoice = true
        cachedVoice = null
        synth.speak(makeUtterance(text, null))
      }
    }
    synth.speak(u)
  } catch {
    if (!warned && import.meta.env.DEV) {
      warned = true
      console.warn('Speech synthesis unavailable')
    }
  }
}

export function speak(text: string, enabled: boolean, cancel = true): void {
  if (!enabled || typeof window === 'undefined') return
  requestMediaAudio()
  if (cancel) cancelSpeech()
  // Recorded coach voice first; the phone voice covers anything not recorded
  if (playClip(text, cancel, () => speakWithPhoneVoice(text, false))) return
  speakWithPhoneVoice(text, cancel)
}

/** iOS loads voices async — call early to warm the cache. Also loads the recorded clips list. */
export function warmVoices(): void {
  if (typeof window === 'undefined') return
  loadClipManifest()
  if (!window.speechSynthesis) return
  window.speechSynthesis.getVoices()
  window.speechSynthesis.addEventListener('voiceschanged', () => {
    cachedVoice = null
    window.speechSynthesis.getVoices()
  })
}
