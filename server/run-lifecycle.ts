import type { Adapter, Script } from './execution.ts'
import type { WorkflowContext } from './workflow-model.ts'

export type RunOutcome = 'success' | 'error' | 'cancelled'
export const runPhases = ['prepare-game', 'start-script', 'complete-script', 'finish-task'] as const
export type RunPhase = typeof runPhases[number]
export type RunStage = RunPhase | 'emulator' | 'game' | 'script-update'
export type RunStageStatus = 'started' | 'completed' | 'failed' | 'skipped' | 'delegated' | 'cancelled'
export type ReportStage = (stage: RunStage, status: RunStageStatus, message?: string) => void

export type RunStageEvent = {
  runId: string
  scriptId: string
  adapter: string
  sequence: number
  stage: RunStage
  status: RunStageStatus
  at: string
  message?: string
  workflow?: Readonly<WorkflowContext>
}

export type RunOptions = {
  signal: AbortSignal
  log: (line: string) => void
  report?: ReportStage
  started?: (message?: string) => void
  output?: (value: unknown) => void
  launchProcess?: (input: RunProcessInput, options: RunOptions) => Promise<void>
}

export type RunProcessInput = Pick<Script, 'command' | 'args' | 'cwd' | 'env'> & { stdin?: string }

export type PreparedTargets = { script: Script; close: () => Promise<void> }
export type TargetRunOptions = Pick<RunOptions, 'signal' | 'log' | 'report'> & { claimAdb?: (address: string, serverPort?: number) => void }

export type RunnerLifecycle = {
  startsPaused?: () => boolean
  snapshot?: (script: Script) => Script
  resourceKeys?: (script: Script) => string[]
  prepare?: (script: Script, options: TargetRunOptions) => Promise<PreparedTargets>
  execute?: (script: Script, options: RunOptions, adapter: Adapter) => Promise<void>
  before?: (script: Readonly<Script>, options: RunOptions) => Promise<void>
  after?: (script: Readonly<Script>, options: RunOptions, outcome: RunOutcome) => Promise<void>
  stage?: (event: RunStageEvent) => void
}

declare module 'cordis' {
  interface Events {
    'mas/script-resource-keys'(script: Readonly<Script>, keys: Set<string>): void
    'mas/before-targets'(script: Readonly<Script>, options: TargetRunOptions, cleanup: (() => Promise<void>)[]): void | Promise<void>
    'mas/before-script'(script: Readonly<Script>, options: RunOptions): void | Promise<void>
    'mas/after-script'(script: Readonly<Script>, options: RunOptions, outcome: RunOutcome): void | Promise<void>
    'mas/run-stage'(event: Readonly<RunStageEvent>): void | Promise<void>
  }
}
