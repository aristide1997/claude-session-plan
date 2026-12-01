// A plugin's state contract must be self-contained, so Step repeats core/plan.d.mts.
export type Step = { id?: string; title: string; status: string; summary: string; after: number[] }

export type View = {
  plan: Step[]
  toolsOff: boolean
  enabledHere?: boolean
  notice?: string
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    'session-plan': { view: Shaped<View> }
  }
}
