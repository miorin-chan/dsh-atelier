import type { ComponentType, ReactNode } from 'react'
import type { PanelFile, RetryButtonProps } from '@miorin/dsh-client-micro-ui/lazy-panel'
import type { ShortcutCommand, ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { UseSidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkbenchSessionSummary, WorkbenchWorkspaceItem, WorkbenchPreference } from './workbench.js'
import type { WorkspaceIcons, WorkspaceTooltip } from './WorkbenchView.js'

export interface ViewJump {
  direction: 'up-left' | 'down-right'
  label: string
  title: string
  onJump(): void
}

export type Refresh = {
  reason: 'manual' | 'focus' | 'visible' | 'reset' | 'activity'
  revision: number
}

export type AtelierBodyProps = {
  scopeId: string
  locale: string
  visible: boolean
  focusRequest: number
  activityAt: number | null
  viewJump?: ViewJump
  refreshShortcut?: ShortcutCatalogEntry
  refresh: Refresh | null
  requestRefresh(): void
} & (
  | { kind: 'workspace'; workspace: WorkbenchWorkspaceItem; slot: object }
  | { kind: 'session'; sessionId: string; cwd: string | null; workspace: WorkbenchWorkspaceItem | null; info: ReturnType<UseSidebarRightTabInfo>; slot: object }
)

interface Command {
  id: string
  label(): string
  aliases?: string[]
  defaults?: ShortcutCommand['defaults']
}

export interface AtelierOptions<Part> {
  panelId: string
  order: number
  storagePrefix: string
  namespace: string
  navLabel(): string
  Icon: ComponentType<{ size?: number; className?: string }>
  icons?: WorkspaceIcons
  Tooltip?: WorkspaceTooltip
  Button?: ComponentType<RetryButtonProps>
  sidebar: {
    id: string
    kind: string
    guideId: string
    order: number
    title(): string
    description(): string
    Title?: ComponentType<{ sessionId?: string; t?: Translate; useTabInfo?: UseSidebarRightTabInfo }>
  }
  shortcuts: {
    sidebar: Command
    workbench: Command
    close: Command
    refresh: Command
    session?: (Command & { run(sessionId: string): void })[]
  }
  load: (() => Promise<Part>) & Partial<Pick<PanelFile<Part>, 'prefetch'>>
  install?(part: Part): () => void
  renderBody(part: Part, props: AtelierBodyProps): ReactNode
  acceptSession?(id: string, row: WorkbenchSessionSummary): boolean
  handoff?(fromScopeId: string, toScopeId: string, options: { preserveTiled: boolean }): void
  onFocus?(): void
  onInvalidate?(reason: 'hidden' | 'blur' | 'reset'): void
  onRemove?(workspace: WorkbenchWorkspaceItem): void
}

export interface Atelier {
  preference: WorkbenchPreference
  openWorkspace(workspaceId: string): void
}
