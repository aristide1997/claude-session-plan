import type { Step } from './plan.mjs'

export type TranscriptIO = {
  size(): Promise<number>
  read(offset: number, length: number): Promise<Uint8Array>
}

export type Transcript = {
  read(): Promise<Step[]>
  apply(entries: unknown[]): Promise<Step[]>
}

export declare function createTranscript(io: TranscriptIO, chunkSize?: number): Transcript
