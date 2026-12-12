import { create } from 'zustand'
import type { Notification, ToastOptions } from '@/types'

interface Toast extends ToastOptions {
  id: string
}

interface FocusTarget {
  view: string
  id?: string
  legacyFallback?: boolean
}

interface AppState {
  activeView: string
  setActiveView: (v: string) => void
  sidebarOpen: boolean
  setSidebarOpen: (v: boolean) => void
  notifications: Notification[]
  setNotifications: (n: Notification[]) => void
  unreadCount: number
  markRead: (id: string) => void
  markAllRead: () => void
  toasts: Toast[]
  addToast: (options: ToastOptions) => void
  removeToast: (id: string) => void
  pendingTransfersCount: number
  setPendingTransfersCount: (count: number) => void
  membreLieuFilter: string | null
  setMembreLieuFilter: (lieu: string | null) => void
  rubriqueSearchFilter: string | null
  setRubriqueSearchFilter: (search: string | null) => void
  // Redirection contextuelle au clic sur une notification (voir Notification.targetView/targetId).
  // Un seul mécanisme générique consommé par les vues via le hook useFocusHighlight —
  // pas de logique par type de notification à maintenir côté frontend.
  focusTarget: FocusTarget | null
  navigateToNotification: (n: { targetView?: string; targetId?: string; legacyFallback?: boolean }) => void
  clearFocusTarget: () => void
}

export const useAppStore = create<AppState>((set, get) => ({
  activeView: 'dashboard',
  setActiveView: (v) => set({ activeView: v, focusTarget: null }),
  sidebarOpen: false,
  setSidebarOpen: (v) => set({ sidebarOpen: v }),

  notifications: [],
  setNotifications: (notifications) => set({
    notifications,
    unreadCount: notifications.filter(n => !n.isRead).length
  }),
  unreadCount: 0,
  markRead: (id) => set(state => ({
    notifications: state.notifications.map(n => n.id === id ? { ...n, isRead: true } : n),
    unreadCount: Math.max(0, state.unreadCount - 1)
  })),
  markAllRead: () => set(state => ({
    notifications: state.notifications.map(n => ({ ...n, isRead: true })),
    unreadCount: 0
  })),

  toasts: [],
  addToast: (options) => {
    const id = Math.random().toString(36).slice(2)
    const toast: Toast = { ...options, id, variant: options.variant ?? 'info', duration: options.duration ?? 4000 }
    set(state => ({ toasts: [...state.toasts.slice(-2), toast] }))
    setTimeout(() => get().removeToast(id), toast.duration)
  },
  removeToast: (id) => set(state => ({ toasts: state.toasts.filter(t => t.id !== id) })),

  pendingTransfersCount: 0,
  setPendingTransfersCount: (count) => set({ pendingTransfersCount: count }),
  membreLieuFilter: null,
  setMembreLieuFilter: (lieu) => set({ membreLieuFilter: lieu }),
  rubriqueSearchFilter: null,
  setRubriqueSearchFilter: (search) => set({ rubriqueSearchFilter: search }),

  focusTarget: null,
  navigateToNotification: (n) => {
    if (!n.targetView) return
    set({ activeView: n.targetView, sidebarOpen: false, focusTarget: { view: n.targetView, id: n.targetId, legacyFallback: n.legacyFallback } })
  },
  clearFocusTarget: () => set({ focusTarget: null }),
}))
