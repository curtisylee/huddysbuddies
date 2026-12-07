/**
 * Every line the workout coach can speak, so each can be pre-recorded as a
 * voice clip (see scripts/generate-arnold-voice.mjs). Lines not listed here
 * still work — they fall back to the phone's built-in voice.
 *
 * Ordered most-heard first, so recording on limited free credits covers the
 * lines Hudson hears every workout before the rarer ones.
 */
import { EXERCISE_DEFS, getExercisesForDay, WEEKLY_SCHEDULE } from '../data/program'
import type { Exercise } from '../types'
import {
  announceExercise,
  announceRestCountdown,
  announceSetRest,
  announceSetStart,
  announceWorkoutComplete,
  announceWorkoutStart,
  coachLine,
  midWorkoutLines,
  transitionLines,
} from './coachCopy'

/** Hudson levels up every 14 workouts; level 10 is ~140 workouts in */
export const MAX_RECORDED_LEVEL = 10
/** Levels recorded early (most likely to be in use right now) */
const EARLY_LEVELS = 2

function exercisesAtLevel(level: number): Exercise[] {
  return WEEKLY_SCHEDULE.flatMap((day) => getExercisesForDay(day.dayIndex, level))
}

const countOf = (ex: Exercise) => (ex.reps === 'hold' ? (ex.holdSeconds ?? 20) : ex.reps)

export function allCoachLines(childName: string, maxLevel = MAX_RECORDED_LEVEL): string[] {
  const lines = new Set<string>()
  const add = (text: string) => lines.add(text)
  const addCounts = (from: number, to: number) => {
    for (let n = from; n <= to; n++) add(String(n))
  }
  const addLevel = (level: number) => {
    for (const ex of exercisesAtLevel(level)) {
      add(announceExercise(ex))
      for (let set = 2; set <= ex.sets; set++) {
        add(announceSetRest(set))
        add(announceSetStart(set))
      }
    }
  }

  // 1. Every workout: start, finish, rest countdowns (useWorkoutSession)
  add(announceWorkoutStart(childName))
  add(announceWorkoutComplete(childName))
  add('you are a champion!')
  for (let s = 5; s >= 1; s--) add(announceRestCountdown(s))

  // 2. Rep / hold counts and exercise calls at the early levels
  const earlyMax = Math.max(...Array.from({ length: Math.min(EARLY_LEVELS, maxLevel) }, (_, i) =>
    Math.max(...exercisesAtLevel(i + 1).map(countOf))))
  addCounts(1, earlyMax)
  for (let level = 1; level <= Math.min(EARLY_LEVELS, maxLevel); level++) addLevel(level)

  // 3. Between exercises and the "Hear coach" button (CoachPanel)
  for (const def of EXERCISE_DEFS) transitionLines(def.name).forEach(add)
  for (const fraction of [0, 0.25, 0.75, 1]) add(coachLine({ childName, fraction, todayComplete: false }))
  add(coachLine({ childName, fraction: 1, todayComplete: true }))
  for (const def of EXERCISE_DEFS) midWorkoutLines(childName, def.name).forEach(add)

  // 4. Higher levels, as Hudson progresses
  let maxCount = earlyMax
  for (let level = EARLY_LEVELS + 1; level <= maxLevel; level++) {
    const levelMax = Math.max(...exercisesAtLevel(level).map(countOf))
    addCounts(maxCount + 1, levelMax)
    maxCount = Math.max(maxCount, levelMax)
    addLevel(level)
  }

  return [...lines]
}
