<script setup lang="ts">
import { computed, onMounted, ref, watch, type Component } from 'vue'
import { useRouter } from 'vue-router'
import {
  LayoutDashboard,
  Banknote,
  TrendingDown,
  TrendingUp,
  Users,
  FlaskConical,
  BedDouble,
  Wallet,
  Scissors,
  Smile,
} from '@lucide/vue'
import api from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { canAccessModule, formatFcfa, formatFcfaShort } from '@/lib/roles'
import type {
  AdminDashboardOverview,
  OperationCategory,
  OperationsByServiceRow,
} from '@/lib/admin-dashboard'
import {
  formatMonthLabel,
  evolutionTextForExport,
  formatTrendPercentLocalized,
  translateDashboardLabel,
  translateTemplate,
} from '@/lib/dashboard-i18n'
import { useAppI18n } from '@/i18n/useAppI18n'
import type { GestionnaireDashboardOverview } from '@/lib/gestionnaire-dashboard'
import UiCard from '@/components/ui/UiCard.vue'
import UiButton from '@/components/ui/UiButton.vue'
import ExportButtons from '@/components/ui/ExportButtons.vue'
import UiStatCard from '@/components/ui/UiStatCard.vue'
import {
  exportBasename,
  exportTablePdf,
  exportWorkbook,
  type ExportColumn,
  type ExportSection,
  type WorkbookSheetDef,
} from '@/lib/table-export'
import RoleDashboardShell from '@/components/dashboard/RoleDashboardShell.vue'
import DashboardLineChart from '@/components/dashboard/DashboardLineChart.vue'
import DashboardDonutChart from '@/components/dashboard/DashboardDonutChart.vue'
import DashboardHorizontalBars from '@/components/dashboard/DashboardHorizontalBars.vue'
import type { SummaryStat } from '@/lib/dashboard-summary'

const router = useRouter()
const auth = useAuthStore()
const { localeCode, isArabic, uiText } = useAppI18n()

function localIsoDate(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const today = new Date()
const dateFrom = ref(localIsoDate(new Date(today.getFullYear(), today.getMonth(), 1)))
const dateTo = ref(localIsoDate(today))

const overview = ref<AdminDashboardOverview | null>(null)
const gestionnaireOverview = ref<GestionnaireDashboardOverview | null>(null)
const loading = ref(false)
const loadError = ref('')
const dismissedNetWarning = ref(false)
let overviewRequestId = 0

const showAdminSection = computed(() =>
  auth.user ? canAccessModule(auth.user.role, 'admin') : false,
)
const showGestionnaireSection = computed(() =>
  auth.user ? canAccessModule(auth.user.role, 'gestionnaire') : false,
)

const isFullMonthRange = computed(() => {
  const [yearRaw, monthRaw] = dateFrom.value.split('-')
  const year = Number(yearRaw)
  const month = Number(monthRaw)
  if (!Number.isFinite(year) || !Number.isFinite(month)) return false
  const monthStart = localIsoDate(new Date(year, month - 1, 1))
  const monthEnd = localIsoDate(new Date(year, month, 0))
  return dateFrom.value === monthStart && dateTo.value === monthEnd
})

const periodQuery = computed(() => ({
  from: dateFrom.value,
  to: dateTo.value,
}))

function formatRegistrationDate(iso: string) {
  const [year, month, day] = iso.split('-')
  if (!year || !month || !day) return iso
  return `${day.padStart(2, '0')}-${month.padStart(2, '0')}-${year}`
}

function formatRegistrationRange(fromIso: string, toIso: string) {
  if (fromIso === toIso) return formatRegistrationDate(fromIso)
  return `${formatRegistrationDate(fromIso)} – ${formatRegistrationDate(toIso)}`
}

const periodCaption = computed(() => {
  void localeCode.value
  const from = dateFrom.value
  const to = dateTo.value
  if (!from || !to) return uiText('Période')
  return formatRegistrationRange(from, to)
})


const REVENUE_COLORS: Record<string, string> = {
  consultations: '#2563eb',
  examens: '#0d9488',
  operations: '#d97706',
  hospitalisation: '#7c3aed',
  autres: '#64748b',
}

const EXPENSE_COLORS: Record<string, string> = {
  salaires: '#7c3aed',
  parts_medecins: '#db2777',
  fournitures: '#2563eb',
  equipements: '#d97706',
  maintenance: '#0d9488',
  autres: '#64748b',
}

const netDataQuality = computed(() => {
  const k = gestionnaireOverview.value?.financialKpis ?? overview.value?.financialKpis
  if (!k) return null
  return {
    missing: k.netIncompleteCostLinesCount,
    estimatedCosts: k.netEstimatedCostLinesCount,
    estimatedShares: k.netEstimatedDoctorSharesCount,
    uncertain: k.netIncompleteCostLinesCount > 0 || k.netEstimatedCostLinesCount > 0 || k.netEstimatedDoctorSharesCount > 0,
    previousUncertain: k.netPreviousUncertain,
  }
})

const summaryStats = computed((): SummaryStat[] => {
  void localeCode.value
  const k = gestionnaireOverview.value?.financialKpis ?? overview.value?.financialKpis
  if (!k) return []
  return [
    {
      id: 'revenue',
      label: translateDashboardLabel(isFullMonthRange.value ? 'Recettes du mois' : 'Recettes de la période'),
      value: formatFcfa(k.revenueMonthFcfa),
      icon: Banknote,
      variant: 'green',
      trend: formatTrendPercentLocalized(k.revenueChangePercent, !isFullMonthRange.value),
    },
    {
      id: 'expenses',
      label: translateDashboardLabel('Autres dépenses'),
      value: formatFcfa(k.otherExpensesFcfa ?? 0),
      icon: TrendingDown,
      variant: 'rose',
      detail: translateTemplate('Entrée : {amount}', {
        amount: formatFcfaShort(k.entriesMonthFcfa ?? 0),
      }),
    },
    {
      id: 'pharmacy-expenses',
      label: translateDashboardLabel('Dépenses pharmacie'),
      value: formatFcfa(k.pharmacyPurchasesFcfa ?? 0),
      icon: Wallet,
      variant: 'amber',
    },
    {
      id: 'net',
      label: uiText(netDataQuality.value?.uncertain ? 'Bénéfice net estimé' : 'Bénéfice net'),
      value: formatFcfa(k.netMonthFcfa),
      icon: TrendingUp,
      variant: 'blue',
      trend: netDataQuality.value?.uncertain || netDataQuality.value?.previousUncertain
        ? ''
        : formatTrendPercentLocalized(k.netChangePercent, !isFullMonthRange.value),
    },
    {
      id: 'payroll',
      label: translateDashboardLabel('Salaires versés'),
      value: formatFcfa(k.payrollSalariesFcfa ?? 0),
      icon: Users,
      variant: 'violet',
      trend: [
        translateTemplate('Avances versées : {amount}', {
          amount: formatFcfa(k.payrollAdvancesFcfa ?? 0),
        }),
        formatTrendPercentLocalized(
          k.payrollSalariesChangePercent ?? 0,
          !isFullMonthRange.value,
        ),
      ].join(' · '),
    },
  ]
})

const filteredTrend = computed(() => overview.value?.monthlyTrend ?? [])

const trendRangeCaption = computed(() => {
  const points = filteredTrend.value
  const first = points[0]
  const last = points[points.length - 1]
  if (first?.fromIso && last?.toIso) return formatRegistrationRange(first.fromIso, last.toIso)
  return periodCaption.value
})

const lineChartLabels = computed(() => {
  void localeCode.value
  const locale = isArabic.value ? 'ar-TD' : 'fr-FR'
  return filteredTrend.value.map((row) =>
    row.fromIso && row.toIso
      ? formatRegistrationRange(row.fromIso, row.toIso)
      : formatMonthLabel(row.year, row.month, locale),
  )
})
const lineChartSeries = computed(() => {
  void localeCode.value
  const points = filteredTrend.value
  return [
    {
      key: 'revenue',
      label: translateDashboardLabel('Recettes'),
      color: '#16a34a',
      values: points.map((row) => row.revenueFcfa),
    },
    {
      key: 'entries',
      label: uiText('Entrées'),
      color: '#0d9488',
      values: points.map((row) => row.entriesFcfa ?? 0),
    },
    {
      key: 'expenses',
      label: translateDashboardLabel('Dépenses'),
      color: '#e11d48',
      values: points.map((row) => row.expensesFcfa),
    },
    {
      key: 'net',
      label: translateDashboardLabel('Bénéfice net'),
      color: '#2563eb',
      values: points.map((row) => row.netFcfa),
    },
  ]
})

const revenueDonut = computed(() =>
  (overview.value?.revenueBreakdown ?? []).map((row) => ({
    ...row,
    percent: row.percent ?? 0,
    color: REVENUE_COLORS[row.key] ?? '#64748b',
  })),
)

const expenseBars = computed(() =>
  (overview.value?.expenseBreakdown ?? []).map((row) => ({
    key: row.key,
    label: row.label,
    amountFcfa: row.amountFcfa,
    color: EXPENSE_COLORS[row.key] ?? '#64748b',
  })),
)

const expenseFlowBars = computed(() => {
  void localeCode.value
  const k = overview.value?.financialKpis
  return [
    {
      key: 'entries',
      label: uiText('Entrées'),
      amountFcfa: k?.entriesMonthFcfa ?? 0,
      color: '#0d9488',
    },
    {
      key: 'exits',
      label: uiText('Sorties'),
      amountFcfa: k?.expensesMonthFcfa ?? 0,
      color: '#e11d48',
    },
  ]
})

const expenseFlowSeries = computed(() => {
  void localeCode.value
  const points = filteredTrend.value
  return [
    {
      key: 'entries',
      label: uiText('Entrées'),
      color: '#0d9488',
      values: points.map((row) => row.entriesFcfa ?? 0),
    },
    {
      key: 'exits',
      label: uiText('Sorties'),
      color: '#e11d48',
      values: points.map((row) => row.expensesFcfa),
    },
  ]
})

const moduleIconByKey: Record<string, Component> = {
  consultations: Users,
  examens: FlaskConical,
  laboratoire: FlaskConical,
  operations: TrendingUp,
  hospitalisation: BedDouble,
  pharmacie: Wallet,
  autres: Banknote,
}

const moduleVariantByKey: Record<string, NonNullable<SummaryStat['variant']>> = {
  consultations: 'teal',
  examens: 'blue',
  laboratoire: 'blue',
  operations: 'amber',
  hospitalisation: 'violet',
  pharmacie: 'green',
  autres: 'cyan',
}

const revenueBreakdownForCards = computed(() =>
  (overview.value?.revenueBreakdown ?? []).filter((row) => row.key.toLowerCase() !== 'operations'),
)

const revenueModuleStats = computed(() => {
  void localeCode.value
  const entriesFcfa = overview.value?.financialKpis.entriesMonthFcfa ?? 0
  // Entrées saisies dans le module Dépenses (ex. ambulance) : comptées dans le bénéfice net.
  const expenseEntriesCard = {
    id: 'revenue-module-depenses-entrees',
    label: translateDashboardLabel('Entrées du module Dépenses'),
    value: formatFcfa(entriesFcfa),
    icon: Wallet,
    variant: 'cyan' as const,
  }
  return [
    ...revenueBreakdownForCards.value.map((row) => {
      const normalizedKey = row.key.toLowerCase()
      const icon = moduleIconByKey[normalizedKey] ?? Banknote
      const variant = moduleVariantByKey[normalizedKey] ?? 'green'
      return {
        id: `revenue-module-${row.key}`,
        label: `${translateDashboardLabel('Entrées')} ${translateDashboardLabel(row.label)}`,
        value: formatFcfa(row.amountFcfa),
        icon,
        variant,
      }
    }),
    expenseEntriesCard,
  ]
})

type OperationGroup = { count: number; amountFcfa: number; services: OperationsByServiceRow[] }

/** Vraies opérations, odontologie et accouchements (« Autres ») de la période filtrée. */
const operationGroups = computed(() => {
  const groups: Record<OperationCategory, OperationGroup> = {
    operation: { count: 0, amountFcfa: 0, services: [] },
    odontologie: { count: 0, amountFcfa: 0, services: [] },
    accouchement: { count: 0, amountFcfa: 0, services: [] },
  }
  for (const row of overview.value?.operationsByService ?? []) {
    if (row.count <= 0) continue
    const group = groups[row.category ?? 'operation']
    group.count += row.count
    group.amountFcfa += row.amountFcfa
    group.services.push(row)
  }
  return groups
})

function operationCountLabel(n: number) {
  void localeCode.value
  return n <= 1
    ? translateTemplate('{n} opération', { n })
    : translateTemplate('{n} opérations', { n })
}

/** Services des vraies opérations, affichés en bas de la carte. */
const operationServicesTrend = computed(() => {
  const services = operationGroups.value.operation.services
  if (!services.length) return periodCaption.value
  return services
    .map((row) => `${row.serviceName} : ${formatFcfa(row.amountFcfa)} (${row.count})`)
    .join(' · ')
})

const operationEntryCards = computed(() => {
  const groups = operationGroups.value
  return [
    {
      id: 'operation',
      label: 'Opérations',
      icon: Scissors,
      variant: 'amber' as const,
      value: formatFcfa(groups.operation.amountFcfa),
      detail: operationCountLabel(groups.operation.count),
      trend: operationServicesTrend.value,
    },
    {
      id: 'odontologie-accouchements',
      label: uiText('Odontologie et accouchements'),
      icon: Smile,
      variant: 'rose' as const,
      value: formatFcfa(groups.odontologie.amountFcfa + groups.accouchement.amountFcfa),
      detail: operationCountLabel(groups.odontologie.count + groups.accouchement.count),
      trend: periodCaption.value,
    },
  ]
})

type DashboardExportRow = { label: string; value: string; extra?: string; extra2?: string }

const kpiColumns: ExportColumn<DashboardExportRow>[] = [
  { header: uiText('Indicateur'), value: (row) => row.label },
  { header: uiText('Valeur'), value: (row) => row.value },
  { header: uiText('Évolution'), value: (row) => row.extra ?? '' },
]

const amountColumns: ExportColumn<DashboardExportRow>[] = [
  { header: uiText('Libellé'), value: (row) => row.label },
  { header: uiText('Montant'), value: (row) => row.value },
  { header: uiText('Part'), value: (row) => row.extra ?? '' },
]

const serviceColumns: ExportColumn<DashboardExportRow>[] = [
  { header: uiText('Service'), value: (row) => row.label },
  { header: uiText('Nombre'), value: (row) => row.extra ?? '' },
  { header: uiText('Montant'), value: (row) => row.value },
]

const simpleColumns: ExportColumn<DashboardExportRow>[] = [
  { header: uiText('Libellé'), value: (row) => row.label },
  { header: uiText('Valeur'), value: (row) => row.value },
]

function percentLabel(percent?: number) {
  if (percent == null || !Number.isFinite(percent)) return ''
  return `${percent.toLocaleString(isArabic.value ? 'ar-TD' : 'fr-FR', { maximumFractionDigits: 1 })} %`
}

function dashboardExportPayload() {
  void localeCode.value
  const title = uiText('Tableau de board')
  const captionRows = [{ label: uiText('Période'), value: periodCaption.value }]
  const sections: ExportSection<DashboardExportRow>[] = []

  const kpiRows: DashboardExportRow[] = summaryStats.value.map((card) => ({
    label: card.label ? String(card.label) : String(card.value),
    value: String(card.value),
    extra: evolutionTextForExport(
      [card.detail, card.trend].filter(Boolean).map(String).join(' · '),
    ),
  }))
  if (kpiRows.length) {
    sections.push({
      title: uiText('Indicateurs'),
      columns: kpiColumns,
      rows: kpiRows,
      columnWidths: [10, 48, 44, 80],
    })
  }

  const revenueRows: DashboardExportRow[] = revenueBreakdownForCards.value.map((row) => ({
    label: `${translateDashboardLabel('Entrées')} ${translateDashboardLabel(row.label)}`,
    value: formatFcfa(row.amountFcfa),
    extra: percentLabel(row.percent),
  }))
  revenueRows.push({
    label: translateDashboardLabel('Entrées du module Dépenses'),
    value: formatFcfa(overview.value?.financialKpis.entriesMonthFcfa ?? 0),
    extra: '',
  })
  for (const card of operationEntryCards.value) {
    revenueRows.push({ label: uiText(card.label), value: card.value, extra: card.detail })
  }
  if (revenueRows.length) {
    sections.push({
      title: uiText('Entrées financières par module'),
      columns: amountColumns,
      rows: revenueRows,
    })
  }

  const expenseRows: DashboardExportRow[] = (overview.value?.expenseBreakdown ?? []).map((row) => ({
    label: translateDashboardLabel(row.label),
    value: formatFcfa(row.amountFcfa),
    extra: percentLabel(row.percent),
  }))
  if (expenseRows.length) {
    sections.push({ title: uiText('Dépenses par catégorie'), columns: amountColumns, rows: expenseRows })
  }

  const financialKpis =
    gestionnaireOverview.value?.financialKpis ?? overview.value?.financialKpis
  if (financialKpis) {
    sections.push({
      title: uiText('Dépenses pharmacie et autres'),
      columns: amountColumns,
      rows: [
        {
          label: uiText('Dépenses pharmacie'),
          value: formatFcfa(financialKpis.pharmacyPurchasesFcfa ?? 0),
        },
        {
          label: uiText('Autres dépenses'),
          value: formatFcfa(financialKpis.otherExpensesFcfa ?? 0),
        },
      ],
      totalsRows: [
        {
          label: uiText('Total'),
          value: formatFcfa(financialKpis.expensesModuleFcfa ?? 0),
        },
      ],
    })
  }

  const operationSections: Array<{ title: string; group: OperationGroup }> = [
    { title: uiText('Opérations par service'), group: operationGroups.value.operation },
    { title: uiText('Odontologie'), group: operationGroups.value.odontologie },
    { title: uiText('Accouchements (Autres)'), group: operationGroups.value.accouchement },
  ]
  for (const { title, group } of operationSections) {
    if (!group.services.length) continue
    sections.push({
      title,
      columns: serviceColumns,
      rows: group.services.map((row) => ({
        label: row.serviceName,
        extra: String(row.count),
        value: formatFcfa(row.amountFcfa),
      })),
      totalsRows: [
        { label: uiText('Total'), value: `${operationCountLabel(group.count)} — ${formatFcfa(group.amountFcfa)}` },
      ],
    })
  }

  if (overview.value?.clinical) {
    const clinical = overview.value.clinical
    sections.push({
      title: uiText('Activité clinique'),
      columns: simpleColumns,
      rows: [
        ...[
          { label: 'Opérations', group: operationGroups.value.operation },
          { label: 'Odontologie', group: operationGroups.value.odontologie },
          { label: 'Accouchements (Autres)', group: operationGroups.value.accouchement },
        ].map((row) => ({
          label: uiText(row.label),
          value: `${formatFcfa(row.group.amountFcfa)} (${operationCountLabel(row.group.count)})`,
        })),
        {
          label: uiText('Patients de la période'),
          value: String(clinical.patientsInPeriod ?? clinical.patientsToday ?? 0),
        },
        { label: uiText('Examens en attente'), value: String(clinical.examsPending ?? 0) },
        { label: uiText('Hospitalisations actives'), value: String(clinical.activeHospitalizations ?? 0) },
      ],
    })
  }

  const trendRows: DashboardExportRow[] = filteredTrend.value.map((row, index) => ({
    label: lineChartLabels.value[index] ?? row.label,
    value: formatFcfa(row.revenueFcfa),
    extra: formatFcfa(row.expensesFcfa),
    extra2: formatFcfa(row.netFcfa),
  }))
  if (trendRows.length) {
    sections.push({
      title: uiText('Évolution mensuelle'),
      columns: [
        { header: uiText('Dates'), value: (row) => row.label },
        { header: uiText('Recettes'), value: (row) => row.value },
        { header: uiText('Dépenses'), value: (row) => row.extra ?? '' },
        { header: uiText('Bénéfice net'), value: (row) => row.extra2 ?? '' },
      ],
      rows: trendRows,
      columnWidths: [12, 62, 36, 36, 36],
    })
  }

  const excelSheets: WorkbookSheetDef[] = sections.map((section) => ({
    name: section.title,
    columns: section.columns,
    rows: section.rows,
    totalsRows: section.totalsRows,
  }))

  return { title, captionRows, sections, excelSheets, hasRows: sections.some((section) => section.rows.length) }
}

function exportDashboardPdf() {
  const payload = dashboardExportPayload()
  exportTablePdf(payload.title, simpleColumns, [], {
    captionRows: payload.captionRows,
    sections: payload.sections,
  })
}

function exportDashboardExcel() {
  const payload = dashboardExportPayload()
  exportWorkbook(exportBasename(payload.title), payload.excelSheets)
}

const canExportDashboard = computed(() => !loading.value && dashboardExportPayload().hasRows)

async function loadOverview() {
  const requestId = ++overviewRequestId
  loading.value = true
  loadError.value = ''
  try {
    const params = dateFrom.value && dateTo.value ? periodQuery.value : {}
    const [adminResponse, gestionnaireResponse] = await Promise.all([
      showAdminSection.value ? api.get<AdminDashboardOverview>('/dashboard/admin', { params }) : null,
      showGestionnaireSection.value ? api.get<GestionnaireDashboardOverview>('/dashboard/gestionnaire', { params }) : null,
    ])
    if (requestId !== overviewRequestId) return
    overview.value = adminResponse?.data ?? null
    gestionnaireOverview.value = gestionnaireResponse?.data ?? null
    if (!dateFrom.value && adminResponse?.data.period?.from && adminResponse.data.period.to) {
      dateFrom.value = adminResponse.data.period.from
      dateTo.value = adminResponse.data.period.to
    }
  } catch {
    if (requestId !== overviewRequestId) return
    loadError.value = 'Impossible de charger le tableau de bord.'
    overview.value = null
    gestionnaireOverview.value = null
  } finally {
    if (requestId === overviewRequestId) loading.value = false
  }
}

onMounted(loadOverview)

watch([dateFrom, dateTo], ([from, to], [prevFrom, prevTo]) => {
  dismissedNetWarning.value = false
  if (!prevFrom && !prevTo) return
  if (from > to) {
    dateTo.value = from
    return
  }
  void loadOverview()
})
</script>

<template>
  <RoleDashboardShell
    title="Tableau de board"
    subtitle=""
    :icon="LayoutDashboard"
    :stats="summaryStats"
    :loading="loading"
    :load-error="loadError"
    @refresh="loadOverview"
  >
    <template #actions>
      <div class="dashboard-period" role="group" :aria-label="uiText('Période')">
        <label class="dashboard-period__field">
          <span class="dashboard-period__label">{{ uiText('Du') }}</span>
          <input
            v-model="dateFrom"
            type="date"
            class="dashboard-period__input"
            :max="dateTo || undefined"
            :aria-label="uiText('Du')"
          />
        </label>
        <label class="dashboard-period__field">
          <span class="dashboard-period__label">{{ uiText('Au') }}</span>
          <input
            v-model="dateTo"
            type="date"
            class="dashboard-period__input"
            :min="dateFrom || undefined"
            :aria-label="uiText('Au')"
          />
        </label>
      </div>
      <UiButton
        v-if="showAdminSection"
        variant="ghost"
        size="sm"
        :icon="Wallet"
        @click="router.push('/admin/depenses')"
      >
        {{ uiText('Comptabilité') }}
      </UiButton>
      <ExportButtons
        :disabled="!canExportDashboard"
        :show-word="false"
        @pdf="exportDashboardPdf"
        @excel="exportDashboardExcel"
      />
      <UiButton variant="ghost" size="sm" :disabled="loading" @click="loadOverview">
        Actualiser
      </UiButton>
    </template>

    <div class="admin-dashboard">
      <p class="net-calculation-hint">
        {{ uiText('Bénéfice net : recettes et entrées, moins les dépenses hors achats de stock, le coût des produits vendus, les salaires et les parts médecins réglées.') }}
      </p>
      <div v-if="netDataQuality?.uncertain && !dismissedNetWarning" class="net-quality-warning" role="status">
        <span>
          {{ uiText('Le bénéfice est estimé : certains coûts d’achat sont absents ou anciens, ou certaines parts réglées ne disposent pas d’un montant historique fiable.') }}
          {{ translateTemplate('Coûts manquants : {missing} · coûts estimés : {costs} · parts estimées : {shares}', {
            missing: netDataQuality.missing,
            costs: netDataQuality.estimatedCosts,
            shares: netDataQuality.estimatedShares,
          }) }}
        </span>
        <button type="button" class="net-quality-warning__close" :aria-label="uiText('Fermer l’avertissement')" @click="dismissedNetWarning = true">×</button>
      </div>
      <section v-if="showAdminSection" class="finance-entry-section">
        <div class="finance-entry-section__header">
          <h3>Entrées financières par module</h3>
          <span>{{ periodCaption }}</span>
        </div>
        <div class="finance-entry-cards">
          <UiStatCard
            v-for="card in revenueModuleStats"
            :key="card.id"
            :label="card.label"
            :value="card.value"
            :icon="card.icon"
            :variant="card.variant"
            compact
          />
          <UiStatCard
            v-for="card in operationEntryCards"
            :key="card.id"
            :label="card.label"
            :value="card.value"
            :detail="card.detail"
            :trend="card.trend"
            :icon="card.icon"
            :variant="card.variant"
            compact
          />
        </div>
      </section>

      <section v-if="showAdminSection" class="clinical-cards">
        <UiStatCard
          label="Patients de la période"
          :value="overview?.clinical.patientsInPeriod ?? overview?.clinical.patientsToday ?? 0"
          :icon="Users"
          variant="teal"
          compact
        />
        <UiStatCard
          label="Examens en attente"
          :value="overview?.clinical.examsPending ?? 0"
          :icon="FlaskConical"
          variant="amber"
          compact
        />
        <UiStatCard
          label="Hospitalisations actives"
          :value="overview?.clinical.activeHospitalizations ?? 0"
          :icon="BedDouble"
          variant="violet"
          compact
        />
      </section>

      <section v-if="showAdminSection" class="charts-grid">
        <UiCard
          title="Évolution mensuelle"
          :description="trendRangeCaption"
          :icon="TrendingUp"
          icon-variant="blue"
        >
          <DashboardLineChart
            :labels="lineChartLabels"
            :series="lineChartSeries"
            :format-value="formatFcfa"
            :loading="loading"
          />
        </UiCard>

        <UiCard
          title="Répartition des recettes"
          :description="isFullMonthRange ? 'Mois en cours' : periodCaption"
          :icon="Banknote"
          icon-variant="green"
        >
          <DashboardDonutChart :slices="revenueDonut" :format-value="formatFcfa" />
        </UiCard>

        <UiCard
          title="Répartition des dépenses"
          :description="isFullMonthRange ? 'Mois en cours' : periodCaption"
          :icon="Wallet"
          icon-variant="rose"
        >
          <DashboardHorizontalBars :rows="expenseBars" :format-value="formatFcfa" />
        </UiCard>

        <UiCard
          class="charts-grid__wide"
          title="Gestion des dépenses : entrées et sorties"
          :description="trendRangeCaption"
          :icon="Wallet"
          icon-variant="blue"
        >
          <div class="expense-flow">
            <DashboardHorizontalBars
              :rows="expenseFlowBars"
              :format-value="formatFcfa"
              empty-label="Aucun mouvement sur la période"
            />
            <DashboardLineChart
              :labels="lineChartLabels"
              :series="expenseFlowSeries"
              :format-value="formatFcfa"
              :loading="loading"
            />
          </div>
        </UiCard>
      </section>
    </div>
  </RoleDashboardShell>
</template>

<style scoped>
@import '@/styles/dashboard-charts.css';

.net-calculation-hint {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.8125rem;
}

.net-quality-warning {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  margin: 0;
  padding: 0.7rem 0.85rem;
  border: 1px solid #fcd34d;
  border-radius: 10px;
  background: #fffbeb;
  color: #92400e;
  font-size: 0.8125rem;
}

.net-quality-warning__close {
  border: 0;
  padding: 0 0.2rem;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 1.25rem;
  line-height: 1;
}
.admin-dashboard {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.finance-entry-section {
  border: 1px solid rgba(22, 163, 74, 0.22);
  border-radius: 14px;
  padding: 0.75rem;
  background: linear-gradient(180deg, rgba(240, 253, 244, 0.75), rgba(255, 255, 255, 0.95));
}

.finance-entry-section__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.5rem;
}

.finance-entry-section__header h3 {
  margin: 0;
  font-size: 0.95rem;
  color: #166534;
}

.finance-entry-section__header span {
  font-size: 0.75rem;
  color: #4b5563;
}

.finance-entry-cards {
  display: flex;
  flex-wrap: nowrap;
  gap: 0.55rem;
}

.finance-entry-cards > * {
  flex: 1 1 0;
  min-width: 0;
}

.charts-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}

.charts-grid > :first-child {
  grid-column: 1 / -1;
}

.charts-grid__wide {
  grid-column: 1 / -1;
}

.expense-flow {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.clinical-cards {
  display: flex;
  flex-wrap: nowrap;
  gap: 0.55rem;
}

.clinical-cards > * {
  flex: 1 1 0;
  min-width: 0;
}

.page-header__actions :deep(.dashboard-period),
.dashboard-period {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.45rem;
}

.dashboard-period__field {
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
}

.dashboard-period__label {
  font-size: 0.625rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.dashboard-period__input {
  height: 2.15rem;
  width: 9.25rem;
  max-width: 100%;
  padding: 0 0.5rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-card);
  color: var(--text);
  font: inherit;
  font-size: 0.8125rem;
}

.trend-filters {
  display: flex;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}

.trend-filters__date {
  max-width: 220px;
}

@media (max-width: 1100px) {
  .charts-grid {
    grid-template-columns: 1fr;
  }

  .charts-grid > :first-child,
  .charts-grid__wide {
    grid-column: auto;
  }
}

@media (max-width: 639px) {
  .finance-entry-cards,
  .clinical-cards {
    flex-wrap: wrap;
  }

  .finance-entry-cards > *,
  .clinical-cards > * {
    flex: 1 1 calc(50% - 0.55rem);
  }
}
</style>
