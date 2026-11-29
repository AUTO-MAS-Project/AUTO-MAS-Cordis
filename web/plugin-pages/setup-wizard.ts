import type { AppearanceSnapshot, ThemeMode, ThemePreview } from '../theme'

export type SetupFlow = {
  steps: { id: string; title: string }[]
  currentStep?: string
  license?: string
  initialized: boolean
}

export type SetupAdvance =
  | { step: 'license'; accepted: true }
  | { step: 'components' }
  | { step: 'appearance'; themeId: string; mode: ThemeMode; railCollapsed: boolean }
  | { step: 'migration'; decision: 'skip' }
  | { step: 'migration'; decision: 'import'; root: string; includeHistory: boolean; confirmed: true }

export type SetupStepProps = {
  flow: SetupFlow
  advancing: boolean
  refresh: number
  appearance?: AppearanceSnapshot
  railCollapsed: boolean
}

export type SetupStepEvents = {
  advance: [input: SetupAdvance]
  themePreview: [preview?: ThemePreview]
}
