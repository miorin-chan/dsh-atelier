/** Shared global page. Only the active workspace mounts the plugin's body. */
import { cloneElement, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ComponentType, HTMLAttributes, KeyboardEvent as ReactKeyboardEvent, ReactElement, ReactNode } from 'react'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import { scriptRuns } from '@miorin/workbench-ui/script-runs'
import type { ViewJump } from './types.js'
import styles from './workbench.css'
import {
  filterWorkspaces,
  resolveSessionWorkspaceId,
  resolveWorkspaceTabs,
  resolveWorkspaceTargetSession,
  shortenWorkspacePath,
  workspaceActivityAt,
  workspaceChoiceRanks,
  workspaceDisplayName,
  workspaceTabLabel,
} from './workbench.js'
import type {
  AcceptSession,
  WorkbenchSessionSummary,
  WorkbenchSessionTarget,
  WorkbenchWorkspaceItem,
  WorkspaceSelectionStore,
  WorkspacesSnapshot,
} from './workbench.js'

const SEARCH_THRESHOLD = 6

function defaultWorkspaceLabel(t: Translate): string | undefined {
  const value = t('workbench.defaultWorkspace')
  return value && value !== 'workbench.defaultWorkspace' ? value : undefined
}

/** Snapshot selector hook matching DSH's `useWorkspaces` standard prop. */
export type UseWorkspacesHook = <Selected>(selector: (snapshot: WorkspacesSnapshot) => Selected) => Selected

/** Use the host's sprite when available, with standalone fallbacks for older shells. */
export type WorkspaceIcons = Partial<Pick<typeof import('@deepseek-ai/dsh-client-ui-primitives'),
  'IconPlusOutlineMedium' | 'IconCloseOutlineMedium' | 'IconFolderCloseRegular'>>

type TooltipProps = {
  label: string
  children: ReactElement<HTMLAttributes<HTMLElement>>
  shortcutKeys?: readonly string[]
  side: 'right' | 'bottom'
  delayMs: number
  maxWidth?: number
}
export type WorkspaceTooltip = ComponentType<TooltipProps>

function NativeTooltip({ label, children, shortcutKeys }: TooltipProps) {
  const title = shortcutKeys?.length ? `${label} (${shortcutKeys.join('')})` : label
  return cloneElement(children, { title })
}

function FolderGlyph({ size = 14 }: { size?: number }) {
  return (
    <svg className="vcs-icon" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.25 4.25A1.25 1.25 0 0 1 3.5 3h2.6a1.25 1.25 0 0 1 .88.37l.9 1.01c.24.27.58.42.94.42h3.68a1.25 1.25 0 0 1 1.25 1.25v5.7A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25v-7.5Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function sessionJumpTitle(target: WorkbenchSessionTarget, t: Translate): string {
  if (target.kind === 'workspace') return t('workbench.openInNewSessionTitle')
  if (target.current) {
    return target.title === null ? t('workbench.returnToCurrentSession') : t('workbench.returnToCurrentSessionTitle', { name: target.title })
  }
  return target.title === null ? t('workbench.openInSession') : t('workbench.openInSessionTitle', { name: target.title })
}

/** Render a user-named Workspace label with balanced CJK/alphabetic runs in Chinese locales. */
function BalancedLabel({ text }: { text: string }) {
  return (
    <>
      {scriptRuns(text).map((run, index) => (
        <span key={index} data-script={run.script}>{run.text}</span>
      ))}
    </>
  )
}

interface WorkspaceListProps {
  tabs: readonly WorkbenchWorkspaceItem[]
  onSelect: (workspaceId: string) => void
  Tooltip: WorkspaceTooltip
  icons?: WorkspaceIcons
  t: Translate
}

/** Follow the same visible order for short lists and filtered results. */
function navigateChoices(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.nativeEvent.isComposing || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button, input'))
  if (rows.length === 0) return
  const index = rows.findIndex(row => row === event.target)
  if ((event.key === 'Home' || event.key === 'End') && rows[index]?.tagName === 'INPUT') return
  event.preventDefault()
  event.stopPropagation()
  let next = 0
  if (event.key === 'ArrowDown') next = (index + 1) % rows.length
  else if (event.key === 'ArrowUp') next = index <= 0 ? rows.length - 1 : index - 1
  else if (event.key === 'End') next = rows.length - 1
  rows[next]?.focus()
}

interface WorkspaceChoicesProps extends WorkspaceListProps {
  items: readonly WorkbenchWorkspaceItem[]
  getChoiceRanks: () => ReadonlyMap<string, number>
  sessionWorkspace: WorkbenchWorkspaceItem | null
}

function WorkspaceChoices({
  items, getChoiceRanks, tabs, sessionWorkspace, onSelect, icons, Tooltip, t,
}: WorkspaceChoicesProps) {
  const [query, setQuery] = useState('')
  // Background session updates must not move the row under the pointer or change Enter's target.
  const [ranks] = useState(getChoiceRanks)
  const ordered = useMemo(() => [...items].sort((a, b) => (
    (ranks.get(a.workspaceId) ?? ranks.size) - (ranks.get(b.workspaceId) ?? ranks.size)
  )), [items, ranks])
  const results = useRef<HTMLDivElement>(null)
  // Enter in the filter always opens the first result, even after navigating to the end.
  const showFirstResult = () => {
    if (results.current) results.current.scrollTop = 0
  }
  const Folder = icons?.IconFolderCloseRegular ?? FolderGlyph
  const opened = useMemo(() => new Set(tabs.map(item => item.workspaceId)), [tabs])
  const defaultName = defaultWorkspaceLabel(t)
  const showSearch = items.length > SEARCH_THRESHOLD
  const filtered = useMemo(
    () => (showSearch ? filterWorkspaces(ordered, query, defaultName) : ordered),
    [ordered, query, showSearch, defaultName],
  )
  return (
    <>
      {showSearch ? (
        <div className="vcs-ws-search-wrap">
          <input
            type="search"
            className="vcs-ws-search"
            value={query}
            placeholder={t('workbench.searchPlaceholder')}
            aria-label={t('workbench.searchPlaceholder')}
            onFocus={showFirstResult}
            onChange={event => {
              setQuery(event.target.value)
              showFirstResult()
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && filtered.length > 0) {
                event.preventDefault()
                event.stopPropagation()
                onSelect(filtered[0].workspaceId)
              }
            }}
          />
        </div>
      ) : null}
      <div className="vcs-picker-choices" ref={results}>
        {filtered.length === 0 ? (
          <p className="vcs-picker-menu-note" role="status">{t('workbench.searchEmpty')}</p>
        ) : filtered.map(item => {
          const name = workspaceDisplayName(item, defaultName)
          const badges = [
            item.workspaceId === sessionWorkspace?.workspaceId && t('workbench.currentSession'),
            opened.has(item.workspaceId) && t('workbench.opened'),
          ].filter(Boolean)
          return (
            <button
              key={item.workspaceId}
              type="button"
              aria-description={item.path}
              className="vcs-menu-item vcs-ws-item"
              onClick={() => { onSelect(item.workspaceId) }}
            >
              <span className="vcs-ws-item-icon" aria-hidden="true"><Folder size={18} /></span>
              <Tooltip label={item.path} side="right" delayMs={400} maxWidth={380}>
                <span className="vcs-ws-item-body">
                  <span className="vcs-ws-item-name"><BalancedLabel text={name} /></span>
                  <span className="vcs-ws-item-path" aria-hidden="true"><bdi dir="ltr">{shortenWorkspacePath(item.path)}</bdi></span>
                </span>
              </Tooltip>
              {badges.length ? <span className="vcs-ws-status">{badges.join('\n')}</span> : null}
            </button>
          )
        })}
      </div>
    </>
  )
}

interface WorkspaceTabBarProps extends WorkspaceListProps {
  Icon: WorkbenchPageProps['Icon']
  panelId: string
  active: WorkbenchWorkspaceItem | null
  onChoose: () => void
  onCancel: () => void
  onClose: (workspaceId: string) => void
  closeBinding?: ShortcutCatalogEntry
}

function updateTabEdges(list: HTMLElement) {
  const remaining = list.scrollWidth - list.clientWidth - list.scrollLeft
  list.toggleAttribute('data-overflow-left', list.scrollLeft > 1)
  list.toggleAttribute('data-overflow-right', remaining > 1)
}

/** The strip survives a workspace change. Only its active tab owns a live panel. */
function WorkspaceTabBar({
  panelId, onChoose, onCancel, onClose, closeBinding, tabs, active, onSelect, icons, Icon, Tooltip, t,
}: WorkspaceTabBarProps) {
  const Folder = icons?.IconFolderCloseRegular ?? FolderGlyph
  const Close = icons?.IconCloseOutlineMedium
  const Plus = icons?.IconPlusOutlineMedium
  // A null entry is the one temporary tab. An empty strip already shows the chooser.
  const entries = !active && tabs.length ? [...tabs, null] : tabs
  const strip = useRef<HTMLDivElement>(null)
  const focusAfterChange = useRef<boolean | null>(null)
  const previous = useRef(active?.workspaceId)

  const focusChoices = () => {
    strip.current?.closest('[data-vcs-workbench]')?.querySelector<HTMLElement>('.vcs-ws-start input, .vcs-ws-start button')?.focus()
  }

  useLayoutEffect(() => {
    const last = previous.current
    previous.current = active?.workspaceId
    // Keyboard close and reopening from the chooser can originate outside the bar.
    const focus = focusAfterChange.current ?? (last !== active?.workspaceId && !tabs.some(tab => tab.workspaceId === last))
    focusAfterChange.current = null
    const list = strip.current
    if (!active && focus) focusChoices()
    const selected = list?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
    if (!list || !selected) return
    if (active && focus) selected.focus({ preventScroll: true })
    const reveal = () => {
      selected.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      updateTabEdges(list)
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    return () => { observer.disconnect() }
  }, [active, tabs])

  const choose = () => {
    if (!active) {
      strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      return focusChoices()
    }
    focusAfterChange.current = true
    onChoose()
  }
  const select = (item: WorkbenchWorkspaceItem | null) => {
    if (!item) return focusChoices()
    if (item !== active) focusAfterChange.current = true
    onSelect(item.workspaceId)
  }
  const close = (item: WorkbenchWorkspaceItem | null, keyboard: boolean) => {
    if (!item) return onCancel()
    // A tap on the last × should not summon the on-screen keyboard.
    focusAfterChange.current = keyboard || tabs.length > 1
    onClose(item.workspaceId)
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + entries.length - 1) % entries.length; break
      case 'ArrowRight': next = (index + 1) % entries.length; break
      case 'Home': next = 0; break
      case 'End': next = entries.length - 1; break
      case 'Delete': next = -1; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    if (next === -1) {
      if (!event.repeat) close(entries[index], true)
    } else select(entries[next])
  }

  return (
    <div className="vcs-ws-bar" data-window-drag="">
      <div
        className="vcs-ws-tabs"
        role={entries.length ? 'tablist' : undefined}
        aria-label={entries.length ? t('workbench.tabList') : undefined}
        ref={strip}
        onScroll={event => { updateTabEdges(event.currentTarget) }}
        onWheel={event => {
          if (!event.ctrlKey && event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY
        }}
      >
        {entries.map((item, index) => {
          const name = item ? workspaceTabLabel(item, tabs, defaultWorkspaceLabel(t)) : t('workbench.chooseWorkspace')
          const selected = item === active
          const closeLabel = t('workbench.closeTab', { name })
          return (
            <div key={item?.workspaceId ?? ''} className="vcs-ws-tab" data-selected={selected || undefined} role="presentation">
              <Tooltip label={item ? `${name}\n${item.path}` : name} side="bottom" delayMs={350} maxWidth={400}>
                <button
                  type="button"
                  role="tab"
                  id={`${panelId}-${index}`}
                  aria-controls={panelId}
                  aria-description={item?.path}
                  aria-selected={selected}
                  aria-keyshortcuts={item ? 'Delete' : 'Delete Escape'}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => { select(item) }}
                  onKeyDown={event => { onKeyDown(event, index) }}
                >
                  {item ? <Folder size={14} /> : <Icon size={14} />}
                  <span className="vcs-ws-label"><BalancedLabel text={name} /></span>
                </button>
              </Tooltip>
              <Tooltip label={closeLabel} shortcutKeys={selected ? closeBinding?.keys : undefined} side="bottom" delayMs={350}>
                <button
                  type="button"
                  tabIndex={-1}
                  className="vcs-ws-close"
                  aria-label={closeLabel}
                  aria-keyshortcuts={selected ? closeBinding?.aria : undefined}
                  onClick={event => { close(item, event.detail === 0) }}
                >
                  {Close ? <Close size={14} /> : <span aria-hidden="true">×</span>}
                </button>
              </Tooltip>
            </div>
          )
        })}
      </div>
      <Tooltip label={t('workbench.openTab')} side="bottom" delayMs={250}>
        <button
          type="button"
          className="vcs-ws-add"
          aria-label={t('workbench.openTab')}
          onClick={choose}
          onKeyDown={event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault()
            event.stopPropagation()
            choose()
          }}
        >
          {Plus ? <Plus size={16} /> : <span aria-hidden="true">+</span>}
        </button>
      </Tooltip>
    </div>
  )
}

export interface WorkbenchPageProps {
  t: Translate
  Icon: ComponentType<{ size?: number; className?: string }>
  Tooltip?: WorkspaceTooltip
  useWorkspaces?: UseWorkspacesHook
  workspaceSelection: WorkspaceSelectionStore
  closeBinding?: ShortcutCatalogEntry
  icons?: WorkspaceIcons
  getCurrentSessionId: () => string | null
  getSessionsById?: () => Readonly<Record<string, WorkbenchSessionSummary | undefined>> | null
  getVisitStamps?: () => Readonly<Record<string, number | undefined>> | null
  subscribeSessions?: (listener: () => void) => () => void
  acceptSession?: AcceptSession
  canOpenSessionTarget?: (target: WorkbenchSessionTarget) => boolean
  onOpenInSession?: (workspace: WorkbenchWorkspaceItem, target: WorkbenchSessionTarget) => void
  renderBody(props: { workspace: WorkbenchWorkspaceItem; activityAt: number | null; viewJump?: ViewJump }): ReactNode
}

const EMPTY_WORKSPACES: WorkspacesSnapshot = Object.freeze({ items: [], archivedSessionIds: [], state: 'idle', phase: 'ready' })
const FALLBACK_USE_WORKSPACES: UseWorkspacesHook = selector => selector(EMPTY_WORKSPACES)
const NOOP_SUBSCRIBE = () => () => {}
const RETURN_NULL = () => null

/** Render the shared stylesheet only while the corresponding main slot is visible. */
export function WorkbenchPage(props: WorkbenchPageProps) {
  return <><style>{styles}</style><WorkspacePageContent {...props} /></>
}

function WorkspacePageContent({
  t,
  Icon,
  Tooltip = NativeTooltip,
  useWorkspaces,
  workspaceSelection,
  closeBinding,
  icons,
  getCurrentSessionId,
  getSessionsById,
  getVisitStamps,
  subscribeSessions,
  acceptSession,
  canOpenSessionTarget,
  onOpenInSession,
  renderBody,
}: WorkbenchPageProps): ReactNode {
  const readWorkspaces = useWorkspaces ?? FALLBACK_USE_WORKSPACES
  const snapshot = readWorkspaces(state => state)
  const items = snapshot?.items ?? []
  const archivedSessionIds = snapshot?.archivedSessionIds ?? []
  const panelId = useId()
  const selection = useSyncExternalStore(workspaceSelection.subscribe, workspaceSelection.getSnapshot)
  const sessionsById = useSyncExternalStore(
    subscribeSessions ?? NOOP_SUBSCRIBE,
    getSessionsById ?? RETURN_NULL,
  )
  const currentSessionId = getCurrentSessionId()

  // A pending or failed refresh can temporarily supply an empty catalog. Only
  // reconcile persistent tabs against an authoritative list of registrations.
  const ready = useWorkspaces !== undefined && snapshot?.items !== undefined
    && snapshot.phase !== 'pending' && snapshot.state !== 'loading' && snapshot.state !== 'error'
  useLayoutEffect(() => {
    if (ready) workspaceSelection.reconcile(items, currentSessionId)
  }, [currentSessionId, items, ready, workspaceSelection])
  const { active, tabs, returnId } = useMemo(() => {
    const resolved = resolveWorkspaceTabs(selection, items, currentSessionId)
    if (resolved === null) return { active: null, tabs: [], returnId: null }
    const byId = new Map(items.map(item => [item.workspaceId, item]))
    return {
      active: resolved.choosing || resolved.activeId === null ? null : byId.get(resolved.activeId) ?? null,
      returnId: resolved.choosing ? resolved.activeId : null,
      tabs: resolved.ids.map(id => byId.get(id)).filter(item => item !== undefined),
    }
  }, [currentSessionId, items, selection])
  const sessionWorkspace = useMemo(() => {
    const id = resolveSessionWorkspaceId(items, currentSessionId)
    return id === null ? null : items.find(item => item.workspaceId === id) ?? null
  }, [currentSessionId, items])
  const sessionTarget = useMemo(() => (
    active === null
      ? null
      : resolveWorkspaceTargetSession(active, { archivedSessionIds, currentSessionId, sessionsById, acceptSession })
  ), [active, archivedSessionIds, currentSessionId, sessionsById, acceptSession])

  const scrollbarTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(scrollbarTimer.current), [active?.workspaceId])
  function revealScrollbar({ currentTarget }: { currentTarget: HTMLElement }) {
    // One wheel step can emit scroll and scrollend before the same paint.
    currentTarget.toggleAttribute('data-show-scrollbar', true)
    clearTimeout(scrollbarTimer.current)
    scrollbarTimer.current = setTimeout(() => currentTarget.removeAttribute('data-show-scrollbar'), 500)
  }

  // A partial catalog may still carry the current row. Keep it mounted, but
  // never start the default workspace's loader while waiting for that row.
  if (items.length === 0 || (!ready && active && selection?.activeId !== active.workspaceId)) {
    const failed = snapshot?.state === 'error'
    if (!failed && (snapshot?.phase === 'pending' || snapshot?.state === 'loading')) {
      return (
        <div className="vcs-workbench-shell vcs-workbench-empty" data-vcs-workbench="" role="status" aria-busy="true">
          {t('workbench.loading')}
        </div>
      )
    }
    return (
      <div className="vcs-workbench-shell vcs-workbench-empty" data-vcs-workbench="">
        <Icon size={24} className="vcs-workbench-empty-icon" />
        <p className="vcs-workbench-empty-title">{failed ? t('workbench.errorTitle') : t('workbench.emptyTitle')}</p>
        {failed ? null : <p className="vcs-workbench-empty-hint">{t('workbench.emptyHint')}</p>}
      </div>
    )
  }

  const shared = { tabs, onSelect: workspaceSelection.select, icons, Tooltip, t }
  const bar = (
    <WorkspaceTabBar
      {...shared} Icon={Icon} active={active} panelId={panelId} closeBinding={closeBinding}
      onChoose={workspaceSelection.openChooser} onCancel={workspaceSelection.cancelChooser} onClose={workspaceSelection.close}
    />
  )
  if (active === null) {
    const getChoiceRanks = () => workspaceChoiceRanks(
      items,
      workspaceSelection.getRecentIds(),
      sessionsById,
      archivedSessionIds,
      acceptSession,
      getVisitStamps?.() ?? null,
    )
    return (
      <div
        className="vcs-workbench-shell"
        data-vcs-workbench={returnId ?? ''}
        data-vcs-choosing={returnId ? '' : undefined}
        tabIndex={returnId ? -1 : undefined}
        onKeyDown={event => {
          if (!returnId || event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return
          event.preventDefault()
          event.stopPropagation()
          workspaceSelection.cancelChooser()
        }}
      >
        {bar}
        <section
          className="vcs-ws-start"
          id={panelId}
          role={returnId ? 'tabpanel' : undefined}
          aria-labelledby={returnId ? `${panelId}-${tabs.length}` : `${panelId}-title`}
          onKeyDown={navigateChoices}
          onPointerEnter={revealScrollbar}
          onScrollCapture={revealScrollbar}
        >
          <Icon size={46} className="vcs-workbench-empty-icon" />
          <h2 id={`${panelId}-title`}>{t('workbench.chooseWorkspace')}</h2>
          <WorkspaceChoices {...shared} items={items} getChoiceRanks={getChoiceRanks} sessionWorkspace={sessionWorkspace} />
        </section>
      </div>
    )
  }

  const showSessionJump = onOpenInSession !== undefined
    && sessionTarget !== null
    && (canOpenSessionTarget === undefined || canOpenSessionTarget(sessionTarget))

  return (
    <div className="vcs-workbench-shell" data-vcs-workbench={active.workspaceId}>
      {bar}
      <div key={active.workspaceId} className="vcs-ws-panel" role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tabs.indexOf(active)}`}>
        {renderBody({
          workspace: active,
          activityAt: workspaceActivityAt(active, null, sessionsById),
          viewJump: showSessionJump ? {
            direction: 'down-right',
            label: t(sessionTarget.kind === 'workspace' ? 'workbench.openInNewSessionTitle' : 'workbench.openInSession'),
            title: sessionJumpTitle(sessionTarget, t),
            onJump: () => { onOpenInSession(active, sessionTarget) },
          } : undefined,
        })}
      </div>
    </div>
  )
}
