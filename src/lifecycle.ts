import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type { AtelierOptions, Refresh } from './types.js'

const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

/** The plugin owns invalidation. Only currently mounted readers receive requests. */
export function createLifecycle(ctx: Context, { onInvalidate: invalidate, onFocus }: Pick<AtelierOptions<unknown>, 'onInvalidate' | 'onFocus'>) {
  const readers = new Set<(reason: Refresh['reason'], scopeId?: string) => void>()
  const visibility = new Set<() => void>()
  function subscribe(listener: () => void) {
    visibility.add(listener)
    return () => { visibility.delete(listener) }
  }
  function request(reason: Refresh['reason'], scopeId?: string) {
    if (visible()) for (const read of readers) read(reason, scopeId)
  }
  ctx.effect(() => {
    const blur = () => invalidate?.('blur')
    const focus = () => {
      if (visible()) onFocus?.()
      request('focus')
    }
    const change = () => {
      if (!visible()) invalidate?.('hidden')
      for (const listener of visibility) listener()
      if (visible()) request('visible')
    }
    const reset = ctx.on?.('connection/reset', () => {
      invalidate?.('reset')
      request('reset')
    })
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', blur)
      window.addEventListener('focus', focus)
      document.addEventListener('visibilitychange', change)
    }
    return () => {
      reset?.()
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', blur)
        window.removeEventListener('focus', focus)
        document.removeEventListener('visibilitychange', change)
      }
      readers.clear()
      visibility.clear()
    }
  }, 'atelier: refresh sources')

  function useRefresh(id: string, activityAt: number | null) {
    const [refresh, setRefresh] = useState<Refresh | null>(null)
    const bump = useCallback((reason: Refresh['reason'], target?: string) => {
      if (!target || id === target) setRefresh(prev => ({ reason, revision: (prev?.revision ?? 0) + 1 }))
    }, [id])
    const previous = useRef(activityAt)
    useEffect(() => {
      readers.add(bump)
      return () => { readers.delete(bump) }
    }, [bump])
    useEffect(() => {
      if (activityAt !== null && activityAt > (previous.current ?? 0)) bump('activity')
      previous.current = activityAt
    }, [activityAt, bump])
    const requestRefresh = useCallback(() => bump('manual'), [bump])
    return { refresh, requestRefresh }
  }
  return {
    useRefresh,
    useVisible: () => useSyncExternalStore(subscribe, visible, visible),
    refresh: (id: string) => request('manual', id),
  }
}
