'use client'
import { useEffect, useState } from 'react'
import { useAppStore } from '@/store/appStore'

export function useNotificationTarget(view: string) {
  return useAppStore(state => state.focusTarget?.view === view ? state.focusTarget.id : undefined)
}

export function useFocusHighlight(ids: string[]): string | undefined {
  const target = useAppStore(state => state.focusTarget)
  const activeView = useAppStore(state => state.activeView)
  const id = target?.view === activeView && target.id && ids.includes(target.id) ? target.id : undefined
  const [highlightedId, setHighlightedId] = useState<string>()

  useEffect(() => {
    if (!id) {
      setHighlightedId(undefined)
      return
    }
    setHighlightedId(id)
    const element = Array.from(document.querySelectorAll<HTMLElement>('[data-focus-id]'))
      .find(node => node.dataset.focusId === id && node.getClientRects().length > 0)
    element?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    const timer = setTimeout(() => setHighlightedId(undefined), 2500)
    return () => clearTimeout(timer)
  }, [id, target])

  return highlightedId
}
