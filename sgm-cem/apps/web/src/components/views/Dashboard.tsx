'use client'

import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Alert, Button, Card, Empty, Progress, Segmented, Select, Skeleton, Statistic, Tag } from 'antd'
import { motion } from 'framer-motion'
import {
  AlertTriangle, Building2, CheckCircle2, CreditCard, Database, FileText,
  FolderOpen, Server, ShieldAlert, TrendingUp, Users, Wallet,
} from 'lucide-react'
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import api from '@/lib/api'
import { ActivityCard } from '@/components/ui/ActivityCard'
import { Avatar } from '@/components/ui/Avatar'
import { formatAmount, formatDateTime, MODE_PAIEMENT_LABELS } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { useAuthStore } from '@/store/authStore'
import type { CollecteursResponse, Contribution, DashboardStats, ModePaiement } from '@/types'
import { GROUPE_LABELS } from './Membres'

interface MonthlyStat {
  month: number; label: string; total: number; count: number
  pending: number; litiges: number; confirmationRate: number
}

interface AnnexSummary { lieu: string; membres: number }
interface FinancialObjectives { year: number; target: number; collected: number; percent: number; items: Array<{ id: string; code: string; title: string; targetAmount: number; collected: number; percent: number }> }
interface AdminSummary { totalUsers: number; activeUsers: number; inactiveUsers: number; onlineUsers: number; cancelledTransfers: number; recentActions: Array<{ id: string; userName: string; action: string; entityType: string; createdAt: string }> }
interface DeveloperHealth { checkedAt: string; services: { api: 'ok' | 'error'; database: 'ok' | 'error'; redis: 'ok' | 'error' }; recentErrors: Array<{ id: string; occurredAt: string; method: string; path: string; statusCode: number; code: string; message: string }> }

const MODE_COLORS: Record<ModePaiement, string> = {
  ESPECES: '#16A34A', MTN_MOMO: '#F5C400', ORANGE_MONEY: '#F97316', YELII: '#7E22CE',
  CARTE_VISA: '#2563EB', VIREMENT: '#7C3AED',
}

const STATUS_COLORS: Record<string, string> = {
  CONFIRME: 'success', EN_ATTENTE_CONFIRMATION: 'warning', LITIGE: 'error', ANNULE: 'default',
}

const STATUS_LABELS: Record<string, string> = {
  CONFIRME: 'Confirmé', EN_ATTENTE_CONFIRMATION: 'En attente', LITIGE: 'Litige', ANNULE: 'Annulé',
}

const MONTH_OPTIONS = [
  { value: 'all', label: "Toute l'année" },
  ...Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1),
    label: new Date(2026, index, 1).toLocaleDateString('fr-FR', { month: 'long' }),
  })),
]

export function Dashboard() {
  const { setActiveView, setMembreLieuFilter } = useAppStore()
  const { user } = useAuthStore()
  const canSeeFundsHolders = user?.role === 'TRESORIER' || user?.role === 'ADMIN' || user?.role === 'DEVELOPER'
  const canSeeAnnexes = ['RESPONSABLE', 'ADJOINT_RESPONSABLE', 'ADMIN', 'DEVELOPER'].includes(user?.role ?? '')
  const canSeeObjectives = ['TRESORIER', 'ADMIN', 'DEVELOPER'].includes(user?.role ?? '')
  const canSeeAdminSummary = user?.role === 'ADMIN' || user?.role === 'DEVELOPER'
  const isDeveloper = user?.role === 'DEVELOPER'
  const currentYear = new Date().getFullYear()
  const [year, setYear] = useState(currentYear)
  const [month, setMonth] = useState(String(new Date().getMonth() + 1))
  const [chartMode, setChartMode] = useState<'montants' | 'taux'>('montants')
  const selectedMonth = month === 'all' ? undefined : Number(month)
  const periodLabel = month === 'all'
    ? `Année ${year}`
    : `${MONTH_OPTIONS.find(option => option.value === month)?.label ?? ''} ${year}`

  const statsQuery = useQuery<DashboardStats>({
    queryKey: ['dashboard-stats', year, month],
    queryFn: async () => (await api.get('/stats/dashboard', { params: { year, ...(selectedMonth ? { month: selectedMonth } : {}) } })).data.data,
    refetchInterval: 30000,
  })
  const monthlyQuery = useQuery<MonthlyStat[]>({
    queryKey: ['monthly-stats', year],
    queryFn: async () => (await api.get('/stats/monthly', { params: { year } })).data.data,
  })
  const collecteursQuery = useQuery<CollecteursResponse>({
    queryKey: ['collecteurs'],
    queryFn: async () => (await api.get('/collecteurs')).data.data,
    enabled: canSeeFundsHolders,
    refetchInterval: 30000,
  })
  const annexesQuery = useQuery<AnnexSummary[]>({
    queryKey: ['dashboard-annexes'],
    queryFn: async () => (await api.get('/stats/annexes')).data.data,
    enabled: canSeeAnnexes,
    refetchInterval: 60000,
  })
  const objectivesQuery = useQuery<FinancialObjectives>({
    queryKey: ['financial-objectives', year],
    queryFn: async () => (await api.get('/stats/financial-objectives', { params: { year } })).data.data,
    enabled: canSeeObjectives,
    refetchInterval: 60000,
  })
  const adminSummaryQuery = useQuery<AdminSummary>({
    queryKey: ['admin-dashboard-summary'],
    queryFn: async () => (await api.get('/stats/admin-summary')).data.data,
    enabled: canSeeAdminSummary,
    refetchInterval: 30000,
  })
  const developerHealthQuery = useQuery<DeveloperHealth>({
    queryKey: ['developer-system-health'],
    queryFn: async () => (await api.get('/developer/system-health')).data.data,
    enabled: isDeveloper,
    refetchInterval: 30000,
  })

  const stats = statsQuery.data
  const monthlyData = useMemo(() => monthlyQuery.data ?? [], [monthlyQuery.data])
  const monthlyTotal = useMemo(() => monthlyData.reduce((sum, item) => sum + item.total, 0), [monthlyData])
  const years = Array.from({ length: 7 }, (_, index) => currentYear - 4 + index)
  const motionProps = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.35 } }

  // flex/gap plutôt que space-y (margin-based) : antd réinitialise margin-bottom
  // sur .ant-card, ce qui annule silencieusement l'espacement Tailwind entre les
  // Card/Panel du dashboard et l'élément suivant — gap sur un conteneur flex ne
  // peut pas être écrasé par la marge d'un enfant.
  return (
    <motion.div {...motionProps} className="flex flex-col gap-4 p-4 pb-20 md:gap-6 md:p-6 lg:pb-6">
      <Card
        variant="borderless"
        className="overflow-hidden shadow-lg"
        styles={{ body: { background: 'linear-gradient(to bottom right, #052005, #0F4A0F 50%, #1A6B1A)' } }}
      >
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <p className="mb-1 text-xs capitalize text-white/60">
              {new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
            </p>
            <h1 className="font-display text-3xl font-semibold text-white md:text-4xl">Bonjour, {user?.firstName ?? '…'}</h1>
            <p className="mt-1 text-sm text-white/65">Culte d&apos;Enfants de Melen · Tableau de bord financier</p>
          </div>
          <div className="grid min-w-32 grid-cols-2 gap-2 sm:flex sm:min-w-[290px]">
            <div><label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-white/60" htmlFor="dashboard-month">Mois</label><Select id="dashboard-month" value={month} onChange={setMonth} options={MONTH_OPTIONS} className="w-full" aria-label="Mois des statistiques" /></div>
            <div><label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-white/60" htmlFor="dashboard-year">Année</label><Select id="dashboard-year" value={year} onChange={setYear} options={years.map(value => ({ value, label: String(value) }))} className="w-full" aria-label="Année des statistiques" /></div>
          </div>
        </div>
      </Card>

      {(statsQuery.isError || monthlyQuery.isError) && (
        <Alert showIcon type="error" message="Impossible de charger le tableau de bord" description="Vérifiez votre connexion puis réessayez." action={<Button size="small" onClick={() => { void statsQuery.refetch(); void monthlyQuery.refetch() }}>Réessayer</Button>} />
      )}

      {['RESPONSABLE', 'ADJOINT_RESPONSABLE', 'TRESORIER', 'ADMIN', 'DEVELOPER'].includes(user?.role ?? '') && (stats?.pendingConfirmations ?? 0) > 0 && (
        <Alert showIcon type="warning" message={`${stats?.pendingConfirmations} validation(s) attendent une action`} description="Ouvrez la file de validation pour examiner les paiements en attente." action={<Button size="small" onClick={() => setActiveView('validations')}>Traiter maintenant</Button>} />
      )}

      {canSeeAdminSummary && <AdminOverviewPanel data={adminSummaryQuery.data} isLoading={adminSummaryQuery.isLoading} isError={adminSummaryQuery.isError} onUsers={() => setActiveView('utilisateurs')} onActivity={() => setActiveView('observabilite')} onTransfers={() => setActiveView('collecteurs')} />}
      {isDeveloper && <DeveloperHealthPanel data={developerHealthQuery.data} isLoading={developerHealthQuery.isLoading} isError={developerHealthQuery.isError} onOpen={() => setActiveView('developer')} />}

      {statsQuery.isLoading ? <DashboardSkeleton /> : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard icon={<Wallet size={20} />} title={month === 'all' ? 'Collecte annuelle' : 'Collecte du mois'} value={stats?.totalCollectedPeriod ?? 0} formatter={formatAmount} color="#1A6B1A" onClick={() => setActiveView('contributions')} />
          <MetricCard icon={<TrendingUp size={20} />} title="Paiements confirmés" value={stats?.totalConfirmedContributions ?? 0} color="#D4A900" iconTextColor="#052005" onClick={() => setActiveView('contributions')} />
          <MetricCard icon={<CheckCircle2 size={20} />} title="À valider" value={stats?.pendingConfirmations ?? 0} color="#2563EB" onClick={() => setActiveView('validations')} />
          <MetricCard icon={<AlertTriangle size={20} />} title="Litiges actifs" value={stats?.litiges ?? 0} color="#DC2626" onClick={() => setActiveView('litiges')} />
        </div>
      )}

      {canSeeAnnexes && <AnnexesPanel data={annexesQuery.data ?? []} isLoading={annexesQuery.isLoading} isError={annexesQuery.isError} onOpen={lieu => { setMembreLieuFilter(lieu); setActiveView('membres') }} onManage={() => setActiveView('membres')} />}

      {canSeeObjectives && <ObjectivesPanel data={objectivesQuery.data} isLoading={objectivesQuery.isLoading} isError={objectivesQuery.isError} onOpenRubrique={code => { useAppStore.getState().setRubriqueSearchFilter(code); setActiveView('rubriques') }} />}

      <div className="grid grid-cols-1 gap-4 md:gap-6 xl:grid-cols-[2fr_1fr]">
        <Panel title="Collectes mensuelles">
          <Segmented block className="mb-4 sm:w-auto" value={chartMode} onChange={value => setChartMode(value as 'montants' | 'taux')} options={[{ label: 'Montants', value: 'montants' }, { label: 'Taux', value: 'taux' }]} />
          {monthlyQuery.isLoading ? <Skeleton active paragraph={{ rows: 7 }} /> : monthlyData.length === 0 ? <Empty description="Aucune donnée mensuelle pour cet exercice" /> : (
            <>
              <ResponsiveContainer width="100%" height={240}>
                {chartMode === 'montants' ? (
                  <AreaChart data={monthlyData} onClick={() => setActiveView('contributions')}>
                    <defs><linearGradient id="amountFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#1A6B1A" stopOpacity={0.3} /><stop offset="100%" stopColor="#1A6B1A" stopOpacity={0.02} /></linearGradient></defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" /><XAxis dataKey="label" interval={1} tick={{ fontSize: 11 }} axisLine={false} tickLine={false} /><YAxis hide /><Tooltip content={<MoneyTooltip />} /><Area type="monotone" dataKey="total" stroke="#1A6B1A" strokeWidth={3} fill="url(#amountFill)" />
                  </AreaChart>
                ) : (
                  <BarChart data={monthlyData} onClick={() => setActiveView('contributions')}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" /><XAxis dataKey="label" interval={1} tick={{ fontSize: 11 }} axisLine={false} tickLine={false} /><YAxis hide domain={[0, 100]} /><Tooltip content={<RateTooltip />} />
                    <Bar dataKey="confirmationRate" radius={[8, 8, 0, 0]}>{monthlyData.map(item => <Cell key={item.month} fill={item.confirmationRate >= 80 ? '#1A6B1A' : item.confirmationRate >= 50 ? '#F59E0B' : '#DC2626'} />)}</Bar>
                  </BarChart>
                )}
              </ResponsiveContainer>
              <div aria-live="polite" className="mt-3 flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500"><span>Total {year} : <strong className="text-[#0F4A0F]">{formatAmount(monthlyTotal)}</strong></span><span>{periodLabel} · {stats?.totalConfirmedContributions ?? 0} contribution(s) confirmée(s)</span></div>
            </>
          )}
        </Panel>

        <Panel title="Répartition des paiements">
          {(stats?.modePaiementStats?.length ?? 0) === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Aucune contribution confirmée" /> : (
            <div>
              <ResponsiveContainer width="100%" height={190}><PieChart onClick={() => setActiveView('contributions')}><Pie data={stats?.modePaiementStats ?? []} dataKey="count" nameKey="modePaiement" innerRadius={50} outerRadius={78} paddingAngle={3}>{(stats?.modePaiementStats ?? []).map(item => <Cell key={item.modePaiement} fill={MODE_COLORS[item.modePaiement]} />)}</Pie><Tooltip content={<ModeTooltip />} /></PieChart></ResponsiveContainer>
              <div className="space-y-2">{(stats?.modePaiementStats ?? []).slice(0, 4).map(item => <div key={item.modePaiement} className="flex items-center justify-between text-sm"><span className="flex items-center gap-2 text-slate-600"><i className="h-2.5 w-2.5 rounded-full" style={{ background: MODE_COLORS[item.modePaiement] }} />{MODE_PAIEMENT_LABELS[item.modePaiement]}</span><strong className="text-[#0F4A0F]">{item.count} ({item.share} %)</strong></div>)}</div>
            </div>
          )}
        </Panel>
      </div>

      <Panel title="Activité récente" extra={<Button type="link" onClick={() => setActiveView('contributions')}>Voir tout</Button>}>
        {statsQuery.isLoading ? <Skeleton active /> : <ActivityTimeline items={stats?.recentContributions ?? []} />}
      </Panel>

      {canSeeFundsHolders && (
        <Panel title="Fonds détenus par collecteur" extra={<Button type="link" onClick={() => setActiveView('collecteurs')}>Voir tout</Button>}>
          {collecteursQuery.isLoading ? <Skeleton active paragraph={{ rows: 4 }} /> : (collecteursQuery.data?.summary?.length ?? 0) === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Aucun fonds détenu par un collecteur actuellement" />
          ) : (
            <div className="space-y-2">
              {(collecteursQuery.data?.summary ?? []).slice(0, 6).map(item => (
                <button
                  key={item.collecteurId}
                  type="button"
                  onClick={() => setActiveView('collecteurs')}
                  className="flex w-full items-center gap-3 rounded-xl border border-slate-100 p-3 text-left transition hover:border-green-300 hover:bg-green-50"
                >
                  <Avatar name={item.collecteurName} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-slate-800">{item.collecteurName}</span>
                    <span className="block truncate text-xs text-slate-400">
                      {item.nbContributions} contribution(s){item.lastValidatedByName ? ` · validé par ${item.lastValidatedByName}` : ''}
                    </span>
                  </span>
                  <strong className="shrink-0 text-sm text-[#1A6B1A]">{formatAmount(item.totalARemettre)}</strong>
                </button>
              ))}
            </div>
          )}
        </Panel>
      )}

      <div className="grid grid-cols-1 gap-4 md:gap-6 xl:grid-cols-2">
        <Panel title="Taux par rubrique">
          {(stats?.contributionRates?.length ?? 0) === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Aucune rubrique active" /> : <div className="space-y-4">{(stats?.contributionRates ?? []).map(item => <button key={item.rubriqueId} onClick={() => { useAppStore.getState().setRubriqueSearchFilter(item.code); setActiveView('rubriques') }} className="w-full text-left"><div className="mb-1 flex justify-between text-xs"><strong className="text-slate-700">{item.code}</strong><span>{item.rate == null ? 'Libre' : `${item.rate} %`}</span></div><Progress percent={Math.min(100, item.rate ?? 0)} showInfo={false} strokeColor={(item.rate ?? 0) >= 80 ? '#1A6B1A' : (item.rate ?? 0) >= 50 ? '#F5C400' : '#EF4444'} /><div className="flex justify-between text-[11px] text-slate-400"><span>{formatAmount(item.total)}</span><span>{item.count} paiement(s)</span></div></button>)}</div>}
        </Panel>

        <Panel title="Actions rapides"><div className="grid grid-cols-2 gap-2">{[
            { icon: Users, label: 'Nouveau membre', view: 'membres' }, { icon: CreditCard, label: 'Enregistrer', view: 'contributions' },
            { icon: CheckCircle2, label: 'Valider', view: 'validations' }, { icon: FileText, label: 'Rapport', view: 'rapports' },
          ].map(action => <Button key={action.label} block className="h-auto py-3" onClick={() => setActiveView(action.view)}><span className="flex flex-col items-center gap-1"><action.icon size={17} /><small>{action.label}</small></span></Button>)}</div></Panel>
      </div>

    </motion.div>
  )
}

function MetricCard({ icon, title, value, suffix, formatter, color, iconTextColor, onClick }: { icon: React.ReactNode; title: string; value: number; suffix?: string; formatter?: (value: number) => string; color: string; iconTextColor?: string; onClick: () => void }) {
  return <Card hoverable className="relative" styles={{ body: { padding: 18 } }}><button type="button" aria-label={`Consulter ${title}`} onClick={onClick} className="absolute inset-0 z-10 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1A6B1A]" /><div className="mb-3"><span className="flex h-10 w-10 items-center justify-center rounded-xl" style={{ background: color, color: iconTextColor ?? '#fff' }}>{icon}</span></div><Statistic title={title} value={value} suffix={suffix} formatter={() => formatter ? formatter(value) : value} valueStyle={{ color: '#0F172A', fontWeight: 700, fontSize: 24 }} /></Card>
}

function DashboardSkeleton() { return <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <Card key={index}><Skeleton active paragraph={{ rows: 2 }} /></Card>)}</div> }

function Panel({ title, extra, children }: { title: string; extra?: React.ReactNode; children: React.ReactNode }) {
  return <Card title={<span className="font-display text-lg font-semibold text-[#0F4A0F]">{title}</span>} extra={extra} className="h-full shadow-sm">{children}</Card>
}

function ActivityTimeline({ items }: { items: Contribution[] }) {
  const navigateToNotification = useAppStore(s => s.navigateToNotification)
  if (!items.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Aucune contribution récente" />
  return (
    <div className="stagger-children space-y-2">
      {items.slice(0, 8).map(item => (
        <ActivityCard
          key={item.id}
          avatar={<Avatar name={item.membre?.user.fullName ?? 'Membre inconnu'} src={item.membre?.user.photoUrl} size="md" />}
          title={item.membre?.user.fullName ?? 'Membre inconnu'}
          subtitle={`${item.rubrique?.code ?? ''} · ${MODE_PAIEMENT_LABELS[item.modePaiement]}`}
          timestamp={item.createdAt}
          onClick={() => navigateToNotification({
            // En attente : direction l'écran où on peut l'action (la confirmer).
            // Déjà tranchée (confirmée/litige/annulée) : direction l'historique.
            targetView: item.statut === 'EN_ATTENTE_CONFIRMATION' ? 'validations' : 'contributions',
            targetId: item.id,
          })}
          trailing={
            <>
              <strong className="block text-sm text-[#1A6B1A]">{formatAmount(item.montant)}</strong>
              <Tag color={STATUS_COLORS[item.statut]} className="m-0">{STATUS_LABELS[item.statut] ?? item.statut}</Tag>
            </>
          }
        />
      ))}
    </div>
  )
}

function MoneyTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ value: number; dataKey?: string }>; label?: string }) {
  if (!active || !payload?.length) return null
  const total = payload.find(item => item.dataKey === 'total')?.value ?? payload[0].value
  return <div className="rounded-xl border border-slate-100 bg-white px-4 py-3 shadow-xl"><p className="text-xs text-slate-500">{label}</p><strong className="text-sm text-[#1A6B1A]">{formatAmount(total)}</strong></div>
}

function RateTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ value: number }>; label?: string }) {
  if (!active || !payload?.length) return null
  return <div className="rounded-xl border border-slate-100 bg-white px-4 py-3 shadow-xl"><p className="text-xs text-slate-500">{label}</p><strong className="text-sm text-[#1A6B1A]">{payload[0].value} % confirmé</strong></div>
}

function ModeTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: { modePaiement: ModePaiement; count: number; total: number; share: number } }> }) {
  if (!active || !payload?.length) return null
  const item = payload[0].payload
  return <div className="rounded-xl border border-slate-100 bg-white px-4 py-3 shadow-xl"><p className="text-xs text-slate-500">{MODE_PAIEMENT_LABELS[item.modePaiement]}</p><strong className="block text-sm text-[#1A6B1A]">{item.count} contribution(s)</strong><span className="text-xs text-slate-400">{formatAmount(item.total)} · {item.share} %</span></div>
}

function AnnexesPanel({ data, isLoading, isError, onOpen, onManage }: { data: AnnexSummary[]; isLoading: boolean; isError: boolean; onOpen: (lieu: string) => void; onManage: () => void }) {
  return <Panel title="Membres par lieu de culte" extra={<Button type="link" onClick={onManage}>Gérer les affectations</Button>}>
    {isError ? <Alert type="error" showIcon message="Les effectifs par lieu de culte n’ont pas pu être chargés." /> : isLoading ? <Skeleton active paragraph={{ rows: 3 }} /> : <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
      {data.map(item => <button key={item.lieu} type="button" onClick={() => onOpen(item.lieu)} className="rounded-xl border border-slate-200 p-4 text-left transition hover:border-green-500 hover:bg-green-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-700">
        <span className="flex items-center gap-2 text-sm font-semibold text-slate-700"><Building2 size={16} className="text-green-700" />{GROUPE_LABELS[item.lieu] ?? item.lieu}</span>
        <strong className="mt-2 block text-2xl text-[#0F4A0F]">{item.membres}</strong><span className="text-xs text-slate-500">membre(s) actif(s) · ouvrir la liste</span>
      </button>)}
    </div>}
  </Panel>
}

function ObjectivesPanel({ data, isLoading, isError, onOpenRubrique }: { data?: FinancialObjectives; isLoading: boolean; isError: boolean; onOpenRubrique: (code: string) => void }) {
  return <Panel title={`Objectif financier ${data?.year ?? new Date().getFullYear()}`}>
    {isError ? <Alert type="error" showIcon message="Les objectifs financiers ne sont pas disponibles." /> : isLoading ? <Skeleton active paragraph={{ rows: 4 }} /> : !data?.items.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Aucun objectif financier défini pour cet exercice" /> : <>
      <button type="button" onClick={() => onOpenRubrique('')} className="mb-4 flex w-full items-center justify-between rounded-xl bg-green-50 p-4 text-left hover:bg-green-100"><span><span className="block text-xs text-slate-500">Réalisation générale</span><strong className="text-lg text-[#0F4A0F]">{formatAmount(data.collected)} / {formatAmount(data.target)}</strong></span><span className="text-2xl font-bold text-green-800">{data.percent} %</span></button>
      <div className="space-y-3">{data.items.map(item => <button key={item.id} type="button" onClick={() => onOpenRubrique(item.code)} className="w-full rounded-lg p-2 text-left hover:bg-slate-50"><div className="mb-1 flex justify-between gap-3 text-sm"><strong className="truncate">{item.title}</strong><span className="shrink-0 font-semibold">{item.percent}%</span></div><Progress percent={Math.min(100, item.percent)} showInfo={false} strokeColor="#1A6B1A" /><div className="flex justify-between text-xs text-slate-500"><span>{item.code}</span><span>{formatAmount(item.collected)} / {formatAmount(item.targetAmount)}</span></div></button>)}</div>
    </>}
  </Panel>
}

function AdminOverviewPanel({ data, isLoading, isError, onUsers, onActivity, onTransfers }: { data?: AdminSummary; isLoading: boolean; isError: boolean; onUsers: () => void; onActivity: () => void; onTransfers: () => void }) {
  if (isError) return <Alert type="error" showIcon message="La synthèse d’administration n’a pas pu être chargée." />
  if (isLoading) return <Card><Skeleton active paragraph={{ rows: 3 }} /></Card>
  const stats = [
    { label: 'Utilisateurs actifs', value: data?.activeUsers ?? 0, action: onUsers, icon: Users },
    { label: 'Connectés récemment', value: data?.onlineUsers ?? 0, action: onUsers, icon: CheckCircle2 },
    { label: 'Comptes inactifs', value: data?.inactiveUsers ?? 0, action: onUsers, icon: ShieldAlert },
    { label: 'Transferts annulés cette année', value: data?.cancelledTransfers ?? 0, action: onTransfers, icon: Wallet },
  ]
  return <Panel title="Vue générale · Administration" extra={<Button type="link" onClick={onActivity}>Journal d’audit</Button>}>
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{stats.map(item => <button key={item.label} type="button" onClick={item.action} className="rounded-xl border border-slate-200 p-4 text-left hover:border-green-400 hover:bg-green-50"><item.icon size={18} className="text-green-700" /><strong className="mt-2 block text-2xl text-slate-900">{item.value}</strong><span className="text-xs text-slate-500">{item.label}</span></button>)}</div>
    <div className="mt-4 border-t pt-3"><h3 className="mb-2 text-sm font-semibold">Dernières actions</h3>{data?.recentActions.length ? <div className="space-y-2">{data.recentActions.slice(0, 5).map(item => <button key={item.id} type="button" onClick={onActivity} className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg px-2 py-2 text-left hover:bg-slate-50"><span className="text-sm"><strong>{item.userName}</strong> · {item.action} {item.entityType}</span><time className="text-xs text-slate-500">{formatDateTime(item.createdAt)}</time></button>)}</div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Aucune action récente" />}</div>
    <Button className="mt-3" onClick={onUsers}>Gérer les comptes utilisateurs</Button>
  </Panel>
}

function DeveloperHealthPanel({ data, isLoading, isError, onOpen }: { data?: DeveloperHealth; isLoading: boolean; isError: boolean; onOpen: () => void }) {
  const labels: Record<string, string> = { api: 'API', database: 'Base de données', redis: 'Redis' }
  return <Panel title="État des services système" extra={<Button type="link" onClick={onOpen}>Observabilité</Button>}>
    {isError ? <Alert type="error" showIcon message="Impossible de vérifier les services. Consultez les journaux de l’API." /> : isLoading ? <Skeleton active paragraph={{ rows: 3 }} /> : <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{Object.entries(data?.services ?? {}).map(([key, status]) => <div key={key} className={`flex items-center justify-between rounded-xl border p-3 ${status === 'ok' ? 'border-green-200 bg-green-50' : 'border-red-200 bg-red-50'}`}><span className="flex items-center gap-2 text-sm font-medium"><Server size={16} />{labels[key] ?? key}</span><Tag color={status === 'ok' ? 'success' : 'error'}>{status === 'ok' ? 'Opérationnel' : 'Erreur'}</Tag></div>)}</div>
      <p className="mt-2 text-xs text-slate-500">Vérifié {data?.checkedAt ? formatDateTime(data.checkedAt) : '—'} · Les erreurs récentes sont gardées en mémoire depuis le dernier redémarrage de l’API.</p>
      <div className="mt-3 border-t pt-3"><h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Database size={15} />Erreurs API récentes</h3>{data?.recentErrors.length ? <div className="space-y-2">{data.recentErrors.map(item => <button key={item.id} type="button" onClick={onOpen} className="w-full rounded-lg border border-red-100 bg-red-50 p-3 text-left hover:border-red-300"><div className="flex flex-wrap justify-between gap-2 text-xs"><strong>{item.method} {item.path} · HTTP {item.statusCode}</strong><time>{formatDateTime(item.occurredAt)}</time></div><p className="mt-1 text-sm">{item.message}</p><span className="text-xs text-slate-500">{item.code} · ouvrir l’observabilité</span></button>)}</div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Aucune erreur serveur récente observée" />}</div>
    </>}
  </Panel>
}
