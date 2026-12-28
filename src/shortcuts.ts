import type { ShortcutCatalogEntry, ShortcutCommand, ShortcutCommandId, ShortcutContext, Shortcuts } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { AtelierOptions } from './types.js'
import type { WorkbenchSessionSummary, WorkspaceSelectionStore } from './workbench.js'

export type SessionRows = Readonly<Record<string, WorkbenchSessionSummary | undefined>>

export function mainSessionId(rows: SessionRows | null): string | null {
  return Object.values(rows ?? {}).find(row => row?.id && (row.retainedBy?.mainView ?? 0) > 0)?.id ?? null
}

type Command = AtelierOptions<unknown>['shortcuts']['close']
type Action = 'close' | 'refresh'

export function binding(shortcuts: Shortcuts | undefined, action: Action, command?: Command) {
  const id = shortcuts?.runtime === 'web' || !command ? `page.${action}` : command.id
  return shortcuts?.catalog?.getSnapshot().find((row: ShortcutCatalogEntry) => row.id === id && row.aria !== undefined)
}

export function registerCommand(shortcuts: Shortcuts, command: Command, resolve: ShortcutCommand['resolve']) {
  const definition: ShortcutCommand = {
    id: command.id as ShortcutCommandId, label: command.label, aliases: command.aliases ?? [],
    defaults: command.defaults ?? {}, regions: ['page', 'editable', 'terminal'], modals: [],
    resolve: context => context?.modal != null ? { status: 'pass' } : resolve(context),
  }
  try {
    return shortcuts.register(definition)
  } catch (error) {
    if (Object.keys(definition.defaults).length) {
      try { return shortcuts.register({ ...definition, defaults: {} }) } catch (retry) { error = retry }
    }
    console.warn(`Could not register ${command.id}`, error)
    return () => {}
  }
}

/** Web exposes the host's effective page binding. Desktop intercepts it before DOM delivery. */
export function registerPageCommand(
  shortcuts: Shortcuts, action: Action, command: Command, selection: WorkspaceSelectionStore,
  active: () => boolean, refresh: (id: string) => void,
) {
  const resolve = ({ target, modal, region, source }: ShortcutContext): ReturnType<ShortcutCommand['resolve']> => {
    if (modal != null || region === 'terminal' || (source && source !== 'keyboard') || !active()) return { status: 'pass' }
    const tabs = selection.getSnapshot()
    const id = tabs?.activeId
    const shell = target?.closest<HTMLElement>('[data-vcs-workbench]')
    if (!id || !shell?.isConnected || shell.dataset.vcsWorkbench !== id ||
      (shell.dataset.vcsChoosing !== undefined) !== !!tabs.choosing ||
      (tabs.choosing && action === 'refresh')) return { status: 'pass' }
    return {
      status: 'handled',
      run() {
        if (!shell.isConnected || !active() || selection.getSnapshot() !== tabs) return
        if (action === 'refresh') refresh(id)
        else if (tabs.choosing) selection.cancelChooser()
        else selection.close(id)
      },
    }
  }
  if (shortcuts.runtime === 'web') {
    return shortcuts.observeFixedInput(input => {
      if (input.type !== 'keydown') return
      const { gesture } = input
      if (gesture.composing || gesture.defaultPrevented || gesture.secondCode !== undefined) return
      const keys = ['alt', 'control', 'meta', 'shift'] as const
      if (!keys.some(key => gesture[key])) return
      const chord = binding(shortcuts, action)?.binding
      if (!chord || chord.secondCode !== undefined || chord.code !== gesture.code) return
      if (keys.some(key => gesture[key] !== chord.modifiers.includes(key))) return
      const result = resolve(input.context)
      if (result.status !== 'handled') return
      input.consume()
      if (!gesture.repeat) result.run()
    })
  }
  const chord = { code: action === 'close' ? 'KeyW' : 'KeyR', modifiers: ['primary', 'alt'] } as const
  return registerCommand(shortcuts, {
    defaults: { 'desktop:macos': chord, 'desktop:windows': chord, 'desktop:linux': chord }, ...command,
  }, resolve)
}
