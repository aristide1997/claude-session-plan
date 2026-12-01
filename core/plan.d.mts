export type Step = { id?: string; title: string; status: string; summary: string; after: number[] }

export declare const taskTools: ReadonlySet<string>

export declare function stepState(step: Step): { kind: 'done' | 'working' | 'queued' | 'waiting'; label: string }

export declare function createPlanReducer(): {
  apply(entry: unknown): void
  plan(): Step[]
}
