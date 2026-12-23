import type { Decode } from '../../../shared/companion-ear.ts'

/** 40 ms of 16 kHz mono PCM, as the panel's microphone hands it over. */
export const FRAME = 1280

export const pcm = (frames: number, value = 1000) => {
  const buffer = Buffer.alloc(frames * FRAME)
  for (let i = 0; i < buffer.length; i += 2) buffer.writeInt16LE(value, i)
  return buffer
}

/** A frame of made noise at an RMS, the same every run. */
let seed = 1
export const noise = (rms: number) => {
  const buffer = Buffer.alloc(FRAME)
  for (let i = 0; i < FRAME; i += 2) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    buffer.writeInt16LE(Math.round(((seed / 0x7fffffff) * 2 - 1) * rms * Math.sqrt(3)), i)
  }
  return buffer
}

/** Frames as loud as a voice. */
export const loud = (pcm: Buffer) => {
  let frames = 0
  for (let at = 0; at < pcm.length; at += FRAME) {
    let energy = 0
    for (let i = 0; i < FRAME; i += 2) energy += pcm.readInt16LE(at + i) ** 2
    if (energy / (FRAME / 2) > 1500 ** 2) frames++
  }
  return frames
}

/** A recogniser: as many of these words as fit in the loud part of what it is given, at eight frames a word. */
export const reading = (said: () => string): Decode => async ({ pcm }) =>
  ({ text: said().split(' ').slice(0, Math.floor(loud(pcm) / 8)).join(' ') })
