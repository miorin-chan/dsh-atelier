import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { UseSidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import type { ComponentType } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createLazyPart, LazyPanel } from '@miorin/dsh-client-micro-ui/lazy-panel'
import type { RetryButtonProps } from '@miorin/dsh-client-micro-ui/lazy-panel'
import { createWorkspaceRecencyStore, maxSessionActivityStamp } from '@miorin/dsh-client-micro-ui/workspace-recency'
import { createLifecycle } from './lifecycle.js'
import { binding, mainSessionId, registerCommand, registerPageCommand } from './shortcuts.js'
import type { SessionRows } from './shortcuts.js'
import type { Atelier, AtelierOptions, AtelierBodyProps } from './types.js'
import { WorkbenchPage } from './WorkbenchView.js'
import type { UseWorkspacesHook } from './WorkbenchView.js'
import { WORKBENCH_DICTIONARIES } from './workbench-locales.js'
import {
  createWorkbenchPreference, createWorkspaceSelectionStore, scheduleSidebarOpen,
  workspaceActivityAt, workspaceDisplayName, workspaceScopeId,
} from './workbench.js'
import type { WorkbenchSessionTarget, WorkbenchWorkspaceItem, WorkspacesSnapshot } from './workbench.js'

export type * from './types.js'
export type { WorkbenchPreference, WorkbenchSessionSummary, WorkbenchWorkspaceItem } from './workbench.js'
export type { WorkspaceIcons, WorkspaceTooltip } from './WorkbenchView.js'
export { workspaceScopeId } from './workbench.js'
export { createReadingStore } from './reading.js'

type WorkspaceId = Parameters<Context['uiWorkspace']['openWorkspace']>[0]
type Keyed = 'main' | 'sidebar.right.pane.tab' | 'sidebar.right.pane.tab.title'
// The open keys of main and sidebar.panellist are declared by the application shell.
interface Slots {
  inject(name: Keyed | 'sidebar.panellist', install: () => () => void): () => void
  register<Props>(options: { name: Keyed; key: string; locale: string } | {
    name: 'sidebar.panellist'; id: string; order: number; label(): string; locale: string
  }, component: ComponentType<Props>): () => void
}
interface MainSlot { useWorkspaces?: UseWorkspacesHook }
interface SidebarSlot extends MainSlot { sessionId: string; useTabInfo: UseSidebarRightTabInfo }
interface Source<T> { list?: { subscribe?(notify: () => void): () => void; getSnapshot?(): T } }
type Services = Pick<Context, 'layout' | 'uiWorkspace' | 'shortcuts'> & {
  sessions: Source<{ byId?: SessionRows }>
  workspaces: Source<WorkspacesSnapshot>
}
const empty: WorkspacesSnapshot = Object.freeze({ phase: 'ready' })
const noop = () => {}
function Retry({ children, onClick }: RetryButtonProps) {
  return <button type="button" onClick={onClick}>{children}</button>
}

/** Install one independent pair of surfaces for the lifetime of a Client plugin. */
export function registerAtelier<Part>(ctx: Context, options: AtelierOptions<Part>): Atelier {
  const { sidebar, shortcuts, panelId, Icon, namespace } = options
  const slots = (ctx as unknown as { slots: Slots }).slots
  function service<K extends keyof Services>(name: K): Services[K] | undefined {
    return (ctx.get ? ctx.get(name) : (ctx as unknown as Services)[name]) as Services[K] | undefined
  }
  const selection = createWorkspaceSelectionStore(options.storagePrefix)
  const sharedRecency = createWorkspaceRecencyStore()
  ctx.effect(() => () => sharedRecency.dispose(), 'atelier: workspace recency')
  const preference = createWorkbenchPreference(options.storagePrefix)
  const body = createLazyPart(Object.assign(async () => options.load(), {
    prefetch: options.load.prefetch ?? (async () => undefined),
  }), part => [part, options.install?.(part) ?? noop])
  ctx.effect(() => body.dispose, 'atelier: body')
  const lifecycle = createLifecycle(ctx, options)
  const language = `${namespace}.atelier`
  ctx.effect(() => {
    const register = ctx.locale.register as (ns: string, dictionaries: typeof WORKBENCH_DICTIONARIES) => () => void
    return register.call(ctx.locale, language, WORKBENCH_DICTIONARIES)
  }, 'atelier: locale')
  const t: Translate = ctx.locale.bind(language)
  const translateLoad = (key: 'loading' | 'load.failed' | 'retry') =>
    t(key === 'load.failed' ? 'workbench.loadFailed' : `workbench.${key}`)
  const subscribeLocale = (notify: () => void) => ctx.locale.subscribe(notify)
  const locale = () => ctx.locale.getLocale().active
  const rows = () => service('sessions')?.list?.getSnapshot?.()?.byId ?? null
  const current = () => mainSessionId(rows())
  const subscribeSessions = (notify: () => void) => service('sessions')?.list?.subscribe?.(notify) ?? noop
  const workspaces = () => service('workspaces')?.list?.getSnapshot?.() ?? empty
  const subscribeWorkspaces = (notify: () => void) => service('workspaces')?.list?.subscribe?.(notify) ?? noop
  const useWorkspaces: UseWorkspacesHook = select => select(useSyncExternalStore(subscribeWorkspaces, workspaces))
  const subscribeKeys = (notify: () => void) => service('shortcuts')?.catalog?.subscribe(notify) ?? noop
  const closeKey = () => binding(service('shortcuts'), 'close', shortcuts.close)
  const refreshKey = () => binding(service('shortcuts'), 'refresh', shortcuts.refresh)
  const sidebarKey = () => binding(service('shortcuts'), 'refresh')
  const activePanel = () => service('layout')?.panelInfo?.getSnapshot()?.activePanelId
  const isActive = () => preference.getSnapshot() && activePanel() === panelId
  const focusListeners = new Set<() => void>()
  let focusRevision = 0
  const subscribeFocus = (notify: () => void) => {
    focusListeners.add(notify)
    return () => { focusListeners.delete(notify) }
  }
  let right: Context['sidebarRight'] | undefined
  let generation = 0
  let stopWaiting = noop
  function cancel() {
    generation++
    stopWaiting()
    stopWaiting = noop
  }
  ctx.effect(() => selection.subscribe(cancel), 'atelier: cancel superseded navigation')

  function openWorkspace(id: string, from?: string) {
    const layout = service('layout')
    if (!preference.getSnapshot() || !layout?.selectPanel) return
    cancel()
    if (from) options.handoff?.(from, workspaceScopeId(id), { preserveTiled: true })
    selection.select(id)
    sharedRecency.recordVisit(id, maxSessionActivityStamp(rows()))
    focusRevision++
    for (const notify of focusListeners) notify()
    layout.selectPanel(panelId as MainPanelId)
  }

  function canOpen(target: WorkbenchSessionTarget) {
    const ui = service('uiWorkspace')
    return !!right && (target.kind === 'workspace' ? !!ui?.openWorkspace :
      !!ui?.openSession || (target.current && !!service('layout')?.selectPanel))
  }
  async function openSession(workspace: WorkbenchWorkspaceItem, target: WorkbenchSessionTarget) {
    if (!canOpen(target)) return
    cancel()
    const ticket = generation
    const ui = service('uiWorkspace')
    let destination: string | undefined
    const superseded = new DOMException('Navigation superseded', 'AbortError')
    function prepare(id: string) {
      // The host cancels the navigation and releases its retained reference if beforeOpen throws.
      if (ticket !== generation || (target.kind === 'workspace' && !isActive())) throw superseded
      const row = rows()?.[id]
      if (row && options.acceptSession && !options.acceptSession(id, row)) throw superseded
      destination = id
      sharedRecency.recordVisit(workspace.workspaceId, maxSessionActivityStamp(rows()))
      options.handoff?.(workspaceScopeId(workspace.workspaceId), id, { preserveTiled: false })
    }
    try {
      if (target.kind === 'session') {
        prepare(target.sessionId)
        if (ui?.openSession) ui.openSession(target.sessionId as SessionId)
        else service('layout')?.selectPanel(null)
      } else {
        await ui?.openWorkspace(target.workspaceId as WorkspaceId, prepare)
      }
      if (right && ticket === generation && destination) {
        stopWaiting = scheduleSidebarOpen(right, destination, sidebar.kind)
      }
    } catch (error) {
      if (error !== superseded) console.warn(`Unable to open ${sidebar.kind}`, error)
    }
  }

  type SurfaceProps<T = AtelierBodyProps> = T extends AtelierBodyProps
    ? Omit<T, 'locale' | 'visible' | 'refresh' | 'requestRefresh'> : never
  function Surface(props: SurfaceProps) {
    const activeLocale = useSyncExternalStore(subscribeLocale, locale, locale)
    const refresh = lifecycle.useRefresh(props.scopeId, props.activityAt)
    return <LazyPanel part={body} t={translateLoad} Button={options.Button ?? Retry}>
      {part => options.renderBody(part, { ...props, ...refresh, visible: true, locale: activeLocale })}
    </LazyPanel>
  }

  function Main(slot: MainSlot) {
    useSyncExternalStore(subscribeLocale, locale, locale)
    const focusRequest = useSyncExternalStore(subscribeFocus, () => focusRevision)
    const closeBinding = useSyncExternalStore(subscribeKeys, closeKey)
    const refreshShortcut = useSyncExternalStore(subscribeKeys, refreshKey)
    const visible = lifecycle.useVisible()
    return <WorkbenchPage t={t} Icon={Icon} Tooltip={options.Tooltip} icons={options.icons}
      workspaceSelection={selection} useWorkspaces={slot.useWorkspaces ?? useWorkspaces}
      closeBinding={closeBinding} getCurrentSessionId={current} getSessionsById={rows}
      getVisitStamps={sharedRecency.getSnapshot}
      subscribeSessions={subscribeSessions} acceptSession={options.acceptSession}
      canOpenSessionTarget={canOpen} onOpenInSession={openSession}
      renderBody={props => visible && <Surface key={props.workspace.workspaceId} {...props} kind="workspace"
        scopeId={workspaceScopeId(props.workspace.workspaceId)} slot={slot} focusRequest={focusRequest}
        refreshShortcut={refreshShortcut} />} />
  }

  function Sidebar(slot: SidebarSlot) {
    const info = slot.useTabInfo()
    const { tab } = info
    const visible = lifecycle.useVisible() && tab.visible
    const revision = tab.navigation?.revision ?? 0
    const previous = useRef({ visible, revision })
    const [focusRequest, focus] = useState(visible && revision > 0 ? 1 : 0)
    useEffect(() => {
      if (visible && (!previous.current.visible || (revision > 0 && previous.current.revision !== revision))) {
        focus(value => value + 1)
      }
      previous.current = { visible, revision }
    }, [visible, revision])
    if (!visible) return null
    return <VisibleSidebar slot={slot} info={info} focusRequest={focusRequest} />
  }

  function VisibleSidebar({ slot, info, focusRequest }: {
    slot: SidebarSlot; info: ReturnType<UseSidebarRightTabInfo>; focusRequest: number
  }) {
    const { sessionId } = slot
    const { tab } = info
    useEffect(() => tab.actions?.bindCommands?.({ refresh: () => lifecycle.refresh(sessionId) }), [tab.actions, sessionId])
    const enabled = useSyncExternalStore(preference.subscribe, preference.getSnapshot)
    const sessions = useSyncExternalStore(subscribeSessions, rows)
    const refreshShortcut = useSyncExternalStore(subscribeKeys, sidebarKey)
    const read = slot.useWorkspaces ?? useWorkspaces
    const workspace = read(snapshot => snapshot?.items?.find(item => item.sessionIds.includes(sessionId)) ?? null)
    const label = options.navLabel()
    const defaultName = t('workbench.defaultWorkspace')
    const resolvedDefault = defaultName && defaultName !== 'workbench.defaultWorkspace' ? defaultName : undefined
    return <Surface key={sessionId} kind="session" sessionId={sessionId} scopeId={sessionId} slot={slot} info={info}
      cwd={sessions?.[sessionId]?.cwd ?? null}
      workspace={workspace} activityAt={workspaceActivityAt(workspace, sessionId, sessions)}
      focusRequest={focusRequest} refreshShortcut={refreshShortcut}
      viewJump={enabled && workspace && service('layout')?.selectPanel ? {
        direction: 'up-left', label: t('workbench.openInWorkbench', { label }),
        title: t('workbench.openInWorkbenchTitle', { label, name: workspaceDisplayName(workspace, resolvedDefault) }),
        onJump: () => openWorkspace(workspace.workspaceId, sessionId),
      } : undefined} />
  }

  function Title() { return <><Icon size={16} />{sidebar.title()}</> }
  ctx.inject(['sidebarRight', 'sidebarRightTabs'], scope => {
    const controller = scope.sidebarRight
    scope.effect(() => {
      right = controller
      const dispose = scope.sidebarRightTabs.register({
        id: sidebar.id, kind: sidebar.kind, title: sidebar.title,
        guide: [{ id: sidebar.guideId, order: sidebar.order, title: sidebar.title,
          commandId: shortcuts.sidebar.id as ShortcutCommandId, description: sidebar.description, icon: Icon }],
      })
      return () => { cancel(); right = undefined; dispose() }
    }, 'atelier: sidebar')
    scope.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register({
      name: 'sidebar.right.pane.tab', key: sidebar.id, locale: namespace,
    }, Sidebar)), 'atelier: sidebar content')
    scope.effect(() => slots.inject('sidebar.right.pane.tab.title', () => slots.register({
      name: 'sidebar.right.pane.tab.title', key: sidebar.id, locale: namespace,
    }, sidebar.Title ?? Title)), 'atelier: sidebar title')
  })

  ctx.effect(() => {
    let unmount: (() => void) | undefined
    function sync() {
      if (!preference.getSnapshot()) {
        cancel()
        unmount?.()
        unmount = undefined
      } else if (!unmount) {
        const main = slots.inject('main', () => slots.register({ name: 'main', key: panelId, locale: language }, Main))
        const nav = slots.inject('sidebar.panellist', () => slots.register({
          name: 'sidebar.panellist', id: panelId, order: options.order, label: options.navLabel, locale: namespace,
        }, Icon))
        unmount = () => {
          if (activePanel() === panelId) service('layout')?.selectPanel(null)
          nav()
          main()
        }
      }
    }
    sync()
    const unsubscribe = preference.subscribe(sync)
    return () => { unsubscribe(); cancel(); unmount?.(); focusListeners.clear() }
  }, 'atelier: global panel')

  ctx.effect(() => {
    let previous: readonly WorkbenchWorkspaceItem[] = []
    function reconcile() {
      const { items, phase, state } = workspaces()
      if (!items || phase === 'pending' || state === 'error' || state === 'loading' || items === previous) return
      const paths = new Map(items.map(item => [item.workspaceId, item.path]))
      for (const item of previous) if (paths.get(item.workspaceId) !== item.path) options.onRemove?.(item)
      previous = items
      if (selection.getSnapshot()) selection.reconcile(items, current())
    }
    reconcile()
    return subscribeWorkspaces(reconcile)
  }, 'atelier: workspace removal')

  ctx.inject(['shortcuts', 'sessions'], scope => {
    const toggle = {
      ...shortcuts.sidebar,
      run() {
        const active = right?.active()
        if (active?.kind === sidebar.kind && right?.isExpanded()) right.hide(active.id)
        else right?.openTab(sidebar.kind)
      },
    }
    for (const command of [toggle, ...(shortcuts.session ?? [])]) {
      scope.effect(() => registerCommand(scope.shortcuts, command, () => {
        const id = current()
        const panel = activePanel()
        if (!id || (panel && panel !== 'conversation') || right?.mounted?.getSnapshot() !== id) return { status: 'pass' }
        const row = rows()?.[id]
        if (options.acceptSession && (!row || !options.acceptSession(id, row))) return { status: 'pass' }
        return { status: 'handled', run: () => {
          if (right?.mounted?.getSnapshot() !== id) return
          if (command !== toggle && (!right.isExpanded() || right.active()?.kind !== sidebar.kind)) {
            right.openTab(sidebar.kind)
          }
          command.run(id)
        } }
      }), `atelier: ${command.id}`)
    }
  })
  ctx.inject(['shortcuts', 'layout'], scope => {
    scope.effect(() => registerCommand(scope.shortcuts, shortcuts.workbench, () => {
      if (!preference.getSnapshot()) return { status: 'pass' }
      return { status: 'handled', run: () => scope.layout.selectPanel(isActive() ? null : panelId as MainPanelId) }
    }), 'atelier: toggle panel')
    for (const action of ['close', 'refresh'] as const) {
      scope.effect(() => registerPageCommand(scope.shortcuts, action, shortcuts[action], selection, isActive,
        id => lifecycle.refresh(workspaceScopeId(id))), `atelier: ${action}`)
    }
  })
  return { preference, openWorkspace: id => openWorkspace(id) }
}
