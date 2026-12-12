'use client'
import { useQuery } from '@tanstack/react-query'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { CheckCircle2, Clock, CreditCard, TrendingUp, Wallet } from 'lucide-react'
import api from '@/lib/api'
import { formatAmount, formatDateTime } from '@/lib/utils'
import { useAuthStore } from '@/store/authStore'
import { useAppStore } from '@/store/appStore'
import { Button } from '@/components/ui/Button'
import { SkeletonCard } from '@/components/ui/Skeleton'
import { StatusBadge } from '@/components/ui/StatusBadge'
import type { CollecteursResponse, Contribution } from '@/types'

interface CollectorDashboardSummary {
  year: number
  monthly: Array<{ month: number; total: number; count: number }>
  yearTotalConfirmed: number
  yearConfirmedCount: number
  totalInYear: number
  pendingCount: number
  confirmedCount: number
  disputeCount: number
  recent: Array<Pick<Contribution, 'id' | 'montant' | 'statut' | 'createdAt'> & { rubrique: { code: string; title: string } }>
}

export function DashboardCollecteur() {
  const { user } = useAuthStore()
  const { setActiveView, navigateToNotification } = useAppStore()

  const year = new Date().getFullYear()
  const { data: summary, isLoading } = useQuery<CollectorDashboardSummary>({
    queryKey: ['collector-dashboard-summary', year],
    queryFn: async () => (await api.get('/collecteurs/dashboard-summary', { params: { year } })).data.data,
    refetchInterval: 30000,
  })
  const { data: funds } = useQuery<CollecteursResponse>({
    queryKey: ['collecteurs'],
    queryFn: async () => (await api.get('/collecteurs')).data.data,
    refetchInterval: 30000,
  })

  const heldFunds = funds?.summary?.find(item => item.collecteurId === user?.id)?.totalARemettre ?? funds?.totals?.totalARemettre ?? 0
  const thisMonth = summary?.monthly.find(item => item.month === new Date().getMonth() + 1)

  return (
    <div className="p-4 md:p-6 pb-20 lg:pb-6 animate-page-enter space-y-5">
      {/* Banner */}
      <div className="relative overflow-hidden rounded-[20px] cross-bg"
        style={{ background: 'linear-gradient(135deg, #052005 0%, #0F4A0F 50%, #1A6B1A 100%)' }}>
        <div className="absolute -top-10 -right-10 w-40 h-40 rounded-full pointer-events-none"
          style={{ background: 'radial-gradient(circle, #F5C400, transparent)', opacity: 0.08 }} />
        <div className="relative z-10 p-5">
          <p className="text-white/60 text-xs">Espace collecteur</p>
          <h1 className="font-display text-white text-2xl font-semibold">{user?.firstName} 👋</h1>
          <p className="text-white/60 text-xs mt-1">Enregistrez des paiements et suivez votre activité</p>
          <Button
            className="mt-4"
            onClick={() => setActiveView('contributions')}
            variant="yellow"
          >
            <CreditCard size={14} />
            Enregistrer un paiement
          </Button>
        </div>
      </div>

      {/* KPIs */}
      {isLoading ? (
        <div className="grid grid-cols-2 gap-4">
          {Array.from({ length: 4 }).map((_, i) => <SkeletonCard key={i} />)}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4">
          <KpiCard icon={Clock} label="En attente" value={String(summary?.pendingCount ?? 0)} color="#F5C400" bg="#FEFCE8" onClick={() => setActiveView('validations')} />
          <KpiCard icon={CheckCircle2} label="Confirmées cette année" value={String(summary?.yearConfirmedCount ?? 0)} color="#1A6B1A" bg="#E8F5E8" onClick={() => setActiveView('contributions')} />
          <KpiCard icon={TrendingUp} label="Litiges" value={String(summary?.disputeCount ?? 0)} color="#DC2626" bg="#FEF2F2" onClick={() => setActiveView('validations')} />
          <KpiCard icon={Wallet} label="Total confirmé cette année" value={formatAmount(summary?.yearTotalConfirmed ?? 0)} color="#2563EB" bg="#EFF6FF" onClick={() => setActiveView('contributions')} />
          <KpiCard icon={Wallet} label="Fonds à remettre" value={formatAmount(heldFunds)} color="#7C3AED" bg="#F5F3FF" onClick={() => setActiveView('collecteurs')} />
        </div>
      )}

      <section className="bg-white rounded-[18px] border border-gray-100 p-5 shadow-[0_2px_12px_rgba(15,74,15,0.04)]">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div><h3 className="font-display font-semibold text-[#0F4A0F]">Mes collectes · {year}</h3><p className="text-xs text-gray-500">{thisMonth?.count ?? 0} confirmée(s) · {formatAmount(thisMonth?.total ?? 0)} ce mois-ci</p></div>
          <button type="button" onClick={() => setActiveView('contributions')} className="text-xs font-semibold text-[#1A6B1A]">Voir les paiements →</button>
        </div>
        {isLoading ? <div className="skeleton h-52 rounded-xl" /> : (
          <ResponsiveContainer width="100%" height={210}>
            <AreaChart data={(summary?.monthly ?? []).map(item => ({ ...item, label: new Date(year, item.month - 1, 1).toLocaleDateString('fr-FR', { month: 'short' }) }))}>
              <defs><linearGradient id="collectorAmountFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#1A6B1A" stopOpacity={0.3} /><stop offset="100%" stopColor="#1A6B1A" stopOpacity={0.02} /></linearGradient></defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" /><XAxis dataKey="label" tick={{ fontSize: 11 }} axisLine={false} tickLine={false} /><YAxis hide />
              <Tooltip formatter={(value: number) => [formatAmount(value), 'Confirmé']} />
              <Area type="monotone" dataKey="total" stroke="#1A6B1A" strokeWidth={3} fill="url(#collectorAmountFill)" />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </section>

      {/* Dernières contributions */}
      <section className="bg-white rounded-[18px] border border-gray-100 overflow-hidden shadow-[0_2px_12px_rgba(15,74,15,0.04)]">
        <div className="px-5 py-4 flex items-center justify-between"
          style={{ background: 'linear-gradient(135deg, #0F4A0F, #1A6B1A)' }}>
          <h3 className="font-display font-semibold text-white text-sm">Mes contributions récentes</h3>
          <button onClick={() => setActiveView('contributions')} className="text-white/70 hover:text-white text-xs transition-colors">
            Voir tout →
          </button>
        </div>

        {isLoading ? (
          <div className="p-4 space-y-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="skeleton h-12 rounded-[10px]" />
            ))}
          </div>
        ) : (summary?.recent ?? []).length === 0 ? (
          <div className="p-8 text-center text-gray-400 text-sm">
            Aucune contribution enregistrée pour le moment.
          </div>
        ) : (
          <div className="divide-y divide-gray-50">
            {(summary?.recent ?? []).slice(0, 8).map(c => (
              <button key={c.id} type="button" onClick={() => navigateToNotification({ targetView: c.statut === 'EN_ATTENTE_CONFIRMATION' ? 'validations' : 'contributions', targetId: c.id })} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50/60 transition-colors">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-gray-800 truncate">{c.rubrique?.title ?? c.rubrique?.code}</p>
                  <p className="text-xs text-gray-400 truncate">{formatDateTime(c.createdAt)}</p>
                </div>
                <div className="text-right shrink-0 space-y-0.5">
                  <p className="font-mono font-bold text-sm text-[#1A6B1A]">{formatAmount(c.montant)}</p>
                  <StatusBadge status={c.statut} dot={false} />
                </div>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

function KpiCard({ icon: Icon, label, value, color, bg, onClick }: {
  icon: React.ElementType; label: string; value: string; color: string; bg: string; onClick?: () => void
}) {
  return (
    <button type="button" onClick={onClick} className="w-full bg-white rounded-[18px] border border-gray-100 p-4 text-left hover:border-green-300 hover:shadow-sm transition">
      <div className="w-9 h-9 rounded-[10px] flex items-center justify-center mb-3" style={{ background: bg, color }}>
        <Icon size={17} />
      </div>
      <p className="font-display font-bold text-[#0F4A0F] text-2xl leading-tight">{value}</p>
      <p className="text-xs text-gray-500 mt-1">{label}</p>
    </button>
  )
}
