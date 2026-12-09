'use client'
import { useAppStore } from '@/store/appStore'
import { Button } from './Button'

export function NotificationSelection({ loading, found }: { loading: boolean; found: boolean }) {
  const clear = useAppStore(state => state.clearFocusTarget)
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-200 bg-white p-3 text-sm" role="status">
      <p>{loading ? 'Recherche de l’élément…' : found ? 'Élément lié à la notification' : 'Cet élément a déjà été traité ou n’est plus accessible.'}</p>
      <Button size="sm" variant="outline" onClick={clear}>Afficher toute la liste</Button>
    </div>
  )
}
