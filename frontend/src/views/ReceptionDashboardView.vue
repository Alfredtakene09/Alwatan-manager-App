<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import {
  LayoutDashboard,
  Search,
  UserPlus,
  ScanLine,
  Waves,
  RotateCcw,
  Pencil,
  X,
  Stethoscope,
  Banknote,
  Printer,
  Lock,
  CircleDollarSign,
  BedDouble,
  FlaskConical,
  History,
  Scissors,
  Percent,
} from '@lucide/vue'
import api from '@/api/client'
import { confirmAppModal, showApiErrorModal, showValidationErrorModal } from '@/lib/api-modal-helper'
import { fullName, formatFcfa, formatFcfaCompact, isDirectionOrGestionnaire } from '@/lib/roles'
import { currencyUnit } from '@/lib/format-fcfa'
import {
  joinPatientFullName,
  parsePatientAge,
  splitPatientFullName,
} from '@/lib/patient-name'
import { normalizePatientAgeUnit, PATIENT_AGE_UNITS, type PatientAgeUnit } from '@/lib/patient-age'
import {
  exportTableExcel,
  exportTablePdf,
  exportTableWord,
  type ExportCell,
  type ExportColumn,
  type ExportSection,
} from '@/lib/table-export'
import { sortPatientsNewestFirst } from '@/lib/patient-sort'
import {
  isExemptCategory,
  showConsultationBillingSummary,
  type PatientCategory,
} from '@/lib/patient-category'
import {
  computeDoctorConsultationShares,
  defaultConsultationAmountForDoctor,
  defaultKineSessionPriceForDoctor,
  doctorConsultationBillingValid,
  doctorUsesQuotaCompensation,
  formatDoctorQuotaShare,
  isKinesitherapieServiceName,
  doctorIsFixedSalary,
  doctorNeedsConsultationAmountInput,
  doctorQuotaHint,
  doctorMatchesService,
  doctorShowsFixedConsultationPrice,
  resolveConsultationAmountForDoctor,
  showDoctorConsultationBilling,
  type ConsultationRenewalPreview,
  type DoctorOption,
} from '@/lib/doctor-compensation'
import {
  buildConsultationReceiptHtml,
  buildDayClosureReceiptHtml,
  cancelPrintWindow,
  ensurePrintWindow,
  openPrintDocument,
  reservePrintWindow,
  DAY_CLOSURE_GROUPS,
  type DayClosureLineGroup,
} from '@/lib/print-document'
import { translateTemplate } from '@/lib/dashboard-i18n'
import { useAuthStore } from '@/stores/auth'
import { useAppI18n } from '@/i18n/useAppI18n'
import UiPageHeader from '@/components/ui/UiPageHeader.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiAlert from '@/components/ui/UiAlert.vue'
import UiFormModal from '@/components/ui/UiFormModal.vue'
import PatientsDataTable from '@/components/ui/PatientsDataTable.vue'
import ExportButtons from '@/components/ui/ExportButtons.vue'
import ReceptionPatientIdentityFields from '@/components/reception/ReceptionPatientIdentityFields.vue'
import ReceptionReductionFields from '@/components/reception/ReceptionReductionFields.vue'
import DoctorSharesReceivablePanel from '@/components/reception/DoctorSharesReceivablePanel.vue'
import HospitalisationView from '@/views/HospitalisationView.vue'
import { matchReceptionReductionPercent } from '@/lib/reception-reduction'
import {
  buildReceptionPatientListParams,
  canonicalReceptionServiceName,
  receptionRadioActivityAmountFcfa,
} from '@/lib/reception-patient-list'

type ReceptionStats = {
  registeredToday: number
  femalePatients: number
  malePatients: number
  examPatientsCount?: number
  hospitalizationPatientsCount?: number
  consultationPatientsCount?: number
  surgeryPatientsCount?: number
  visitsToday: number
  revenueTodayFcfa: number
  expensesTodayFcfa?: number
  netTodayFcfa?: number
  isPersonalScope?: boolean
  consultationsTodayFcfa?: number
  entriesTodayFcfa?: number
  examsTodayFcfa?: number
  surgeryTodayFcfa?: number
  hospitalizationTodayFcfa?: number
  doctorShareFcfa?: number
  examPatientIds?: string[]
  hospitalizationPatientIds?: string[]
  consultationPatientIds?: string[]
  operationPatientIds?: string[]
  registeredPatientIds?: string[]
  radioPatientsCount?: number
  echoPatientsCount?: number
  radioPatientIds?: string[]
  echoPatientIds?: string[]
  totalCollectedFcfa?: number
  /** Recettes moins la part des médecins. */
  clinicShareFcfa?: number
  activityAmountsFcfa?: Partial<
    Record<'exam' | 'hospitalization' | 'consultation' | 'operation' | 'radio' | 'echo', number>
  >
  activityDoctorShareFcfa?: Partial<
    Record<'exam' | 'hospitalization' | 'consultation' | 'operation' | 'radio' | 'echo', number>
  >
}

type Patient = {
  id: string
  code: string
  firstName: string
  lastName: string
  age?: number | null
  ageUnit?: PatientAgeUnit | null
  phone?: string
  service?: string | null
  gender?: string
  category?: PatientCategory
  treatingDoctorId?: string | null
  treatingDoctor?: Doctor | null
  createdBy?: { id: string; firstName: string; lastName: string } | null
  updatedBy?: { id: string; firstName: string; lastName: string } | null
  createdAt?: string
  canDelete?: boolean
  active?: boolean
  consultationPayment?: {
    invoiceId: string
    invoiceNumber: string
    status: string
    amountFcfa: number
    paidAmountFcfa: number
    remainingFcfa: number
    payable: boolean
    paidAt?: string | null
  } | null
}

type Doctor = DoctorOption
type ServiceOption = { id: string; name: string }

function findDoctor(doctorId: string) {
  return doctors.value.find((doctor) => doctor.id === doctorId)
}

type PatientDetail = Patient & {
  category?: PatientCategory
  treatingDoctorId?: string | null
  treatingDoctor?: Doctor | null
  waitingVisit?: {
    doctorId?: string | null
    doctor?: Doctor | null
    serviceName?: string | null
    billingKind?: 'consultation' | 'exam'
    consultationFeeFcfa?: number | null
    reductionFcfa?: number | null
    consultationAmountFcfa?: number | null
    invoiceNumber?: string | null
    totalFcfa?: number | null
  } | null
  consultationPayment?: Patient['consultationPayment']
}

type ReceiptData = {
  patientCode: string
  patientName: string
  doctorName: string
  amount: number
  reduction: number
  total: number
  invoiceNumber?: string
  date: string
  age?: number | null
  ageUnit?: PatientAgeUnit | null
  gender?: string | null
  phone?: string | null
  processedBy?: string
  isKinesitherapie?: boolean
}

const { uiText, clinicServiceText, dateText, localeCode } = useAppI18n()
const auth = useAuthStore()
const isReceptionist = computed(() => auth.user?.role === 'RECEPTIONNISTE')
const route = useRoute()
const router = useRouter()
const printingPatientId = ref<string | null>(null)

type HospitalisationPageTab = 'plan' | 'queue' | 'hospitalized'
type ReceptionPageTab = 'enregistrement' | 'doctor-shares' | HospitalisationPageTab

const HOSPITALISATION_TABS: HospitalisationPageTab[] = ['plan', 'queue', 'hospitalized']

const canSeeDoctorSharesTab = computed(() =>
  Boolean(auth.user && isDirectionOrGestionnaire(auth.user.role)),
)
const activeReceptionTab = ref<ReceptionPageTab>('enregistrement')
const isHospitalisationTab = computed(() =>
  HOSPITALISATION_TABS.includes(activeReceptionTab.value as HospitalisationPageTab),
)

function tabFromRouteQuery(): ReceptionPageTab {
  const raw = route.query.tab
  if (raw === 'plan' || raw === 'hospitalized') return raw
  if (raw === 'queue' || raw === 'hospitaliser') return 'hospitalized'
  if (raw === 'doctor-shares' && canSeeDoctorSharesTab.value) return 'doctor-shares'
  return 'enregistrement'
}

function persistReceptionTab(next: ReceptionPageTab) {
  const current = tabFromRouteQuery()
  if (current === next) return
  const query = { ...route.query }
  if (next === 'enregistrement') {
    delete query.tab
  } else {
    query.tab = next
  }
  void router.replace({ query })
}

function selectReceptionTab(next: ReceptionPageTab) {
  activeReceptionTab.value = next
  persistReceptionTab(next)
}

function openRegisteredPatientsList() {
  document.getElementById('patients-registered-list')?.scrollIntoView({
    behavior: 'smooth',
    block: 'start',
  })
}

const selectedActivityCard = ref('')

function openDashboardStat(id: string) {
  if (historyMode.value) {
    historyMode.value = false
    void loadPatients()
  }
  const nextActivityCard = selectedActivityCard.value === id ? '' : id
  if (nextActivityCard && serviceFilter.value.trim()) {
    serviceFilter.value = ''
  }
  selectedActivityCard.value = nextActivityCard
  openRegisteredPatientsList()
}

const receptionTabs = computed(() => {
  void localeCode.value
  const tabs: Array<{ id: ReceptionPageTab; label: string; icon: typeof UserPlus }> = [
    { id: 'enregistrement', label: uiText('Enregistrement'), icon: UserPlus },
    { id: 'plan', label: uiText('Salles'), icon: LayoutDashboard },
  ]
  if (canSeeDoctorSharesTab.value) {
    tabs.push({
      id: 'doctor-shares',
      label: uiText('Part médecin'),
      icon: CircleDollarSign,
    })
  }
  return tabs
})

watch(canSeeDoctorSharesTab, (canSee) => {
  if (!canSee && activeReceptionTab.value === 'doctor-shares') {
    selectReceptionTab('enregistrement')
  }
})

watch(
  () => route.query.tab,
  () => {
    activeReceptionTab.value = tabFromRouteQuery()
  },
  { immediate: true },
)

function currentReceptionistName() {
  return auth.user ? fullName(auth.user.firstName, auth.user.lastName) : undefined
}

function todayInputValue() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

const patients = ref<Patient[]>([])
const historyMode = ref(false)
const canSeeColleagueHistory = computed(() =>
  ['RECEPTIONNISTE', 'ADMIN', 'GESTIONNAIRE', 'COMPTABLE'].includes(auth.user?.role ?? ''),
)
const doctors = ref<Doctor[]>([])
const services = ref<ServiceOption[]>([])
const listFrom = ref(todayInputValue())
const listTo = ref(todayInputValue())
const serviceFilter = ref('')
const receptionists = ref<{ id: string; name: string }[]>([])
const filterReceptionistId = ref('')
const filterDoctorId = ref('')
const canFilterByReceptionist = computed(() => auth.user?.role !== 'RECEPTIONNISTE')
const canFilterByDoctor = computed(() => auth.user?.role === 'ADMIN')
const selectedReceptionistName = computed(() => {
  if (!filterReceptionistId.value) return ''
  return receptionists.value.find((item) => item.id === filterReceptionistId.value)?.name ?? ''
})
const selectedDoctorName = computed(() => {
  if (!filterDoctorId.value) return ''
  const doctor = doctors.value.find((item) => item.id === filterDoctorId.value)
  return doctor ? fullName(doctor.firstName, doctor.lastName) : ''
})
const sortedDoctors = computed(() =>
  [...doctors.value].sort((a, b) => {
    const byLast = a.lastName.localeCompare(b.lastName, 'fr', { sensitivity: 'base' })
    if (byLast !== 0) return byLast
    return a.firstName.localeCompare(b.firstName, 'fr', { sensitivity: 'base' })
  }),
)
function filteredDoctorsByService(serviceName: string) {
  return !serviceName
    ? sortedDoctors.value
    : sortedDoctors.value.filter((doctor) => doctorMatchesService(doctor, serviceName))
}
const formServiceDoctors = computed(() => {
  const matched = filteredDoctorsByService(form.value.service)
  if (form.value.service && !matched.length) return sortedDoctors.value
  return matched
})
const editServiceDoctors = computed(() => {
  const matched = filteredDoctorsByService(editForm.value.service)
  if (editForm.value.service && !matched.length) return sortedDoctors.value
  return matched
})
const stats = ref<ReceptionStats>({
  registeredToday: 0,
  femalePatients: 0,
  malePatients: 0,
  visitsToday: 0,
  revenueTodayFcfa: 0,
})
const loadingStats = ref(false)
const printingCumul = ref(false)
const dayClosed = ref(false)
const closingDay = ref(false)
const search = ref('')
const message = ref('')
const messageType = ref<'success' | 'error'>('success')
let messageTimer: ReturnType<typeof setTimeout> | undefined

function showAlert(text: string, type: 'success' | 'error' = 'success') {
  if (messageTimer) clearTimeout(messageTimer)
  message.value = text
  messageType.value = type
  if (type === 'success') {
    messageTimer = setTimeout(() => {
      message.value = ''
      messageTimer = undefined
    }, 3000)
  }
}

function clearAlert() {
  if (messageTimer) clearTimeout(messageTimer)
  messageTimer = undefined
  message.value = ''
}
const loadingPatients = ref(false)
const submitting = ref(false)
const showModal = ref(false)
const showEditModal = ref(false)
const showReconsultModal = ref(false)
const selectedPatient = ref<PatientDetail | null>(null)
const savingEdit = ref(false)
const loadingEdit = ref(false)
const submittingReconsult = ref(false)
const togglingPatientId = ref<string | null>(null)

const reconsultForm = ref({
  fullName: '',
  age: '',
  ageUnit: 'YEARS' as PatientAgeUnit,
  phone: '',
  service: '',
  gender: 'F',
  category: 'STANDARD' as PatientCategory,
  doctorId: '',
  treatingDoctorId: '',
  consultationAmount: '',
  reduction: '0',
  sessionsCount: '1',
  sessionPrice: '',
})
const formReductionPercent = ref('')
const editReductionPercent = ref('')
const reconsultReductionPercent = ref('')
const renewalPreview = ref<ConsultationRenewalPreview | null>(null)
const loadingRenewalPreview = ref(false)

const editForm = ref({
  fullName: '',
  age: '',
  ageUnit: 'YEARS' as PatientAgeUnit,
  phone: '',
  service: '',
  gender: 'F',
  category: 'STANDARD' as PatientCategory,
  doctorId: '',
  treatingDoctorId: '',
  consultationAmount: '',
  reduction: '0',
})

const form = ref({
  fullName: '',
  age: '',
  ageUnit: 'YEARS' as PatientAgeUnit,
  phone: '',
  service: '',
  gender: 'F',
  category: 'STANDARD' as PatientCategory,
  doctorId: '',
  treatingDoctorId: '',
  consultationAmount: '',
  reduction: '0',
  sessionsCount: '1',
  sessionPrice: '',
})

const formParsedName = computed(() => splitPatientFullName(form.value.fullName))
const editParsedName = computed(() => splitPatientFullName(editForm.value.fullName))
const formAge = computed(() => parsePatientAge(form.value.age, form.value.ageUnit))
const editAge = computed(() => parsePatientAge(editForm.value.age, editForm.value.ageUnit))
const editAgeMax = computed(
  () => PATIENT_AGE_UNITS.find((unit) => unit.value === editForm.value.ageUnit)?.max ?? 150,
)
const editAgeUnitOptions = computed(() =>
  PATIENT_AGE_UNITS.map((unit) => ({ value: unit.value, label: uiText(unit.label) })),
)

const formAmount = computed(() => Number(form.value.consultationAmount) || 0)
const formReduction = computed(() => Math.max(0, Number(form.value.reduction) || 0))
const formIsKine = computed(() => isKinesitherapieServiceName(form.value.service))
const formSessionsCount = computed(() => Math.max(0, Math.floor(Number(form.value.sessionsCount) || 0)))
const formSessionPrice = computed(() => Math.max(0, Number(form.value.sessionPrice) || 0))
const formEffectiveAmount = computed(() => {
  if (formBillingExempt.value) return 0
  if (formIsKine.value) return formSessionsCount.value * formSessionPrice.value
  return resolveConsultationAmountForDoctor(formDoctor.value, formAmount.value)
})
const formTotal = computed(() => Math.max(0, formEffectiveAmount.value - formReduction.value))

const editAmount = computed(() => Number(editForm.value.consultationAmount) || 0)
const editReduction = computed(() => Math.max(0, Number(editForm.value.reduction) || 0))
/** Montant déjà saisi sur la ligne : on ne le remplace pas par le tarif actuel de la fiche. */
const editEffectiveAmount = computed(() => {
  if (editBillingExempt.value) return 0
  if (editForm.value.consultationAmount.trim() !== '') return Math.max(0, editAmount.value)
  return resolveConsultationAmountForDoctor(editDoctor.value, editAmount.value)
})
const editTotal = computed(() => Math.max(0, editEffectiveAmount.value - editReduction.value))

const formBillingExempt = computed(() => isExemptCategory(form.value.category))
const editBillingExempt = computed(() => isExemptCategory(editForm.value.category))

/** Médecin dont le montant affiché est encore celui chargé : on ne le réécrit qu’au changement. */
let lastPricedEditDoctorId = ''
/** Évite que les watchers écrasent le montant et la réduction pendant le chargement. */
let hydratingEditForm = false

const formDoctor = computed(() => findDoctor(form.value.doctorId))
const editDoctor = computed(() => findDoctor(editForm.value.doctorId))
const editHasConsultation = computed(() => {
  const visit = selectedPatient.value?.waitingVisit
  if (!visit) return false
  return Boolean(
    visit.doctorId ||
      visit.serviceName ||
      (visit.consultationAmountFcfa ?? 0) > 0 ||
      visit.invoiceNumber,
  )
})
const reconsultDoctor = computed(() => findDoctor(reconsultForm.value.doctorId))

const reconsultIsKine = computed(() => isKinesitherapieServiceName(reconsultForm.value.service))
const reconsultBillingExempt = computed(() => isExemptCategory(reconsultForm.value.category))
const reconsultServiceDoctors = computed(
  () => doctors.value.filter((d) => doctorMatchesService(d, reconsultForm.value.service)),
)
const reconsultSessionsCount = computed(() => Math.max(0, Math.floor(Number(reconsultForm.value.sessionsCount) || 0)))
const reconsultSessionPrice = computed(() => Math.max(0, Number(reconsultForm.value.sessionPrice) || 0))
const reconsultAmount = computed(() => Number(reconsultForm.value.consultationAmount) || 0)

const formDoctorQuotaHint = computed(() => doctorQuotaHint(formDoctor.value, formEffectiveAmount.value))
const editDoctorQuotaHint = computed(() => doctorQuotaHint(editDoctor.value, editEffectiveAmount.value))
const reconsultDoctorQuotaHint = computed(() =>
  doctorQuotaHint(
    reconsultDoctor.value,
    resolveConsultationAmountForDoctor(
      reconsultDoctor.value,
      Number(reconsultForm.value.consultationAmount) || 0,
    ),
  ),
)

const showFormConsultationBilling = computed(
  () =>
    showConsultationBillingSummary(form.value.category) &&
    !formBillingExempt.value &&
    (formIsKine.value || showDoctorConsultationBilling(formDoctor.value)),
)
/** Kiné : % et part du médecin calculés sur le montant net des séances. */
const formKineShare = computed(() => {
  const doctor = formDoctor.value
  if (!formIsKine.value || !doctor || !doctorUsesQuotaCompensation(doctor)) return null
  return {
    quotaLabel: formatDoctorQuotaShare(doctor),
    doctorShareFcfa: computeDoctorConsultationShares(formTotal.value, doctor).doctorShareFcfa,
  }
})
/** Modification : montant du médecin choisi (tarif et %), réduction comprise. */
const showEditConsultationFields = computed(
  () =>
    editHasConsultation.value &&
    showConsultationBillingSummary(editForm.value.category) &&
    !editBillingExempt.value,
)
const reconsultEffectiveAmount = computed(() => {
  if (reconsultBillingExempt.value) return 0
  if (reconsultIsKine.value) return reconsultSessionsCount.value * reconsultSessionPrice.value
  if (renewalPreview.value?.withinValidity) return 0
  return (
    renewalPreview.value?.amountFcfa ??
    resolveConsultationAmountForDoctor(
      reconsultDoctor.value,
      reconsultAmount.value,
    )
  )
})
const reconsultReduction = computed(() => Math.max(0, Number(reconsultForm.value.reduction) || 0))
const reconsultTotal = computed(() => Math.max(0, reconsultEffectiveAmount.value - reconsultReduction.value))
const showReconsultConsultationBilling = computed(
  () =>
    Boolean(selectedPatient.value) &&
    !(selectedPatient.value?.category && isExemptCategory(selectedPatient.value.category)) &&
    !renewalPreview.value?.withinValidity &&
    (reconsultIsKine.value || showDoctorConsultationBilling(reconsultDoctor.value)) &&
    reconsultEffectiveAmount.value > 0,
)

function collectNewPatientValidationErrors(): string[] {
  const issues: string[] = []
  const { firstName, lastName } = formParsedName.value
  const phoneDigits = form.value.phone.replace(/\D/g, '')
  const phoneRaw = form.value.phone.trim()

  if (!form.value.fullName.trim()) {
    issues.push('Indiquez le nom et le prénom du patient.')
  } else {
    if (firstName.length < 2) {
      issues.push('Le prénom doit contenir au moins 2 lettres (séparez nom et prénom par un espace).')
    }
    if (lastName.length < 2) {
      issues.push('Le nom doit contenir au moins 2 lettres (séparez nom et prénom par un espace).')
    }
  }

  if (phoneRaw && phoneDigits.length < 6) {
    issues.push('Le téléphone doit contenir au moins 6 chiffres.')
  }

  if (formAge.value === null) {
    issues.push('Indiquez un âge valide.')
  }

  if (!form.value.service) {
    issues.push('Sélectionnez un service.')
  }

  if (!form.value.doctorId) {
    issues.push('Sélectionnez un médecin.')
  }

  if (!formBillingExempt.value && formIsKine.value) {
    if (formSessionsCount.value < 1) {
      issues.push('Indiquez au moins 1 séance.')
    } else if (formSessionPrice.value <= 0) {
      issues.push('Indiquez le prix d’une séance.')
    } else if (formReduction.value > formEffectiveAmount.value) {
      issues.push('La réduction ne peut pas dépasser le montant des séances.')
    } else if (formTotal.value <= 0) {
      issues.push('Le total à payer doit être supérieur à 0.')
    }
  } else if (
    !formBillingExempt.value &&
    showDoctorConsultationBilling(formDoctor.value)
  ) {
    if (formEffectiveAmount.value <= 0) {
      issues.push('Indiquez un montant de consultation supérieur à 0.')
    } else if (formReduction.value > formEffectiveAmount.value) {
      issues.push('La réduction ne peut pas dépasser le montant de la consultation.')
    } else if (formTotal.value <= 0) {
      issues.push('Le total à payer doit être supérieur à 0.')
    }
  }

  return issues
}

function collectEditPatientValidationErrors(): string[] {
  const issues: string[] = []
  const { firstName, lastName } = editParsedName.value

  if (!editForm.value.fullName.trim()) {
    issues.push('Indiquez le nom et le prénom du patient.')
  } else {
    if (firstName.length < 2) {
      issues.push('Le prénom doit contenir au moins 2 lettres (séparez nom et prénom par un espace).')
    }
    if (lastName.length < 2) {
      issues.push('Le nom doit contenir au moins 2 lettres (séparez nom et prénom par un espace).')
    }
  }

  if (editAge.value === null) {
    issues.push('Indiquez un âge valide.')
  }

  if (editHasConsultation.value && !editForm.value.service) {
    issues.push('Sélectionnez un service.')
  }

  if (editHasConsultation.value && !editForm.value.doctorId) {
    issues.push('Sélectionnez un médecin.')
  }

  if (showEditConsultationFields.value) {
    if (editEffectiveAmount.value <= 0) {
      issues.push('Indiquez un montant de consultation supérieur à 0.')
    } else if (editReduction.value > editEffectiveAmount.value) {
      issues.push('La réduction ne peut pas dépasser le montant de la consultation.')
    } else if (editTotal.value <= 0) {
      issues.push('Le total à payer doit être supérieur à 0.')
    }
  }

  return issues
}

function collectReceptionistEditValidationErrors(): string[] {
  const issues: string[] = []
  const { firstName, lastName } = editParsedName.value
  const phoneDigits = editForm.value.phone.replace(/\D/g, '')
  if (firstName.length < 2 || lastName.length < 2) {
    issues.push('Indiquez le nom et le prénom du patient (au moins 2 lettres chacun).')
  }
  if (editAge.value === null) {
    issues.push('Indiquez un âge valide.')
  }
  if (editForm.value.phone.trim() && phoneDigits.length < 6) {
    issues.push('Le téléphone doit contenir au moins 6 chiffres.')
  }
  if (!editForm.value.service) {
    issues.push('Sélectionnez un service.')
  }
  if (editHasConsultation.value && !editForm.value.doctorId) {
    issues.push('Sélectionnez un médecin.')
  }
  return issues
}

function collectReconsultValidationErrors(): string[] {
  const issues: string[] = []
  
  if (!reconsultForm.value.fullName.trim()) {
    issues.push('Indiquez le nom et le prénom du patient.')
  }
  if (!reconsultForm.value.age.trim()) {
    issues.push('Indiquez l\'âge du patient.')
  }
  if (!reconsultForm.value.service) {
    issues.push('Sélectionnez un service.')
  }
  if (!reconsultForm.value.doctorId) {
    issues.push('Sélectionnez un médecin.')
  }
  
  if (reconsultIsKine.value && !reconsultBillingExempt.value) {
    if (!reconsultForm.value.sessionsCount?.trim()) {
      issues.push('Indiquez le nombre de séances.')
    } else if (reconsultSessionsCount.value < 1) {
      issues.push('Le nombre de séances doit être au moins 1.')
    }
    if (!reconsultForm.value.sessionPrice?.trim()) {
      issues.push('Indiquez le prix par séance.')
    } else if (reconsultSessionPrice.value <= 0) {
      issues.push('Le prix par séance doit être positif.')
    }
  }
  
  const patient = selectedPatient.value
  if (patient?.category && isExemptCategory(patient.category)) return issues
  if (renewalPreview.value?.withinValidity) return issues

  if (!reconsultIsKine.value) {
    const amount =
      renewalPreview.value?.amountFcfa ?? (Number(reconsultForm.value.consultationAmount) || 0)

    if (
      !doctorShowsFixedConsultationPrice(reconsultDoctor.value) &&
      !(doctorConsultationBillingValid(reconsultDoctor.value, amount) || amount === 0)
    ) {
      issues.push('Indiquez un montant de consultation valide.')
    }

    if (showReconsultConsultationBilling.value && amount > 0) {
      if (reconsultReduction.value > amount) {
        issues.push('La réduction ne peut pas dépasser le montant de la consultation.')
      } else if (reconsultTotal.value <= 0) {
        issues.push('Le total à payer doit être supérieur à 0.')
      }
    }
  }

  return issues
}

const activityPatientIds = computed(() => {
  switch (selectedActivityCard.value) {
    case 'lab':
      return stats.value.examPatientIds ?? []
    case 'hospitalization':
      return stats.value.hospitalizationPatientIds ?? []
    case 'consultations':
      return stats.value.consultationPatientIds ?? []
    case 'surgery':
      return stats.value.operationPatientIds ?? []
    case 'radio':
      return stats.value.radioPatientIds ?? []
    case 'echo':
      return stats.value.echoPatientIds ?? []
    default:
      // Liste du jour : chargée directement par période, sans dépendre des statistiques.
      return null
  }
})

const activityPatients = ref<Patient[]>([])
const loadingActivityPatients = ref(false)
let activityPatientsRequest = 0

function patientMatchesSearch(patient: Patient, query: string) {
  const haystack = [patient.code, patient.firstName, patient.lastName, patient.phone ?? '']
    .join(' ')
    .toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => haystack.includes(term))
}

const visiblePatients = computed(() => {
  const query = search.value.trim()
  if (query) {
    return patients.value.filter((patient) => patientMatchesSearch(patient, query))
  }

  const ids = historyMode.value ? null : activityPatientIds.value
  const source = ids
    ? activityPatients.value
    : historyMode.value
      ? patients.value
      : patients.value.filter((patient) => patient.active !== false)
  return source
})

async function loadActivityPatients() {
  const ids = activityPatientIds.value
  const request = ++activityPatientsRequest
  if (!ids?.length) {
    activityPatients.value = []
    loadingActivityPatients.value = false
    return
  }
  loadingActivityPatients.value = true
  try {
    const { data } = await api.get<Patient[]>('/patients', {
      params: { ids: ids.join(',') },
    })
    if (request !== activityPatientsRequest) return
    const order = new Map(ids.map((id, index) => [id, index]))
    activityPatients.value = (Array.isArray(data) ? data : []).sort(
      (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
    )
  } catch {
    if (request !== activityPatientsRequest) return
  } finally {
    if (request === activityPatientsRequest) loadingActivityPatients.value = false
  }
}

watch(activityPatientIds, () => {
  void loadActivityPatients()
})

const searchLabel = computed(() =>
  search.value.trim()
    ? translateTemplate('{n} résultat(s)', { n: visiblePatients.value.length })
    : translateTemplate('{n} dossier(s) affiché(s)', { n: visiblePatients.value.length }),
)

const listDateLabel = computed(() => {
  if (search.value.trim()) return uiText('Toutes les dates')

  const formatOne = (value: string) => {
    if (!value) return uiText("Aujourd'hui")
    const [y, m, d] = value.split('-').map(Number)
    if (!y || !m || !d) return value
    return dateText(new Date(y, m - 1, d), {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })
  }
  const from = listFrom.value || todayInputValue()
  const to = listTo.value || from
  if (from === to) return formatOne(from)
  return translateTemplate('du {from} au {to}', {
    from: formatOne(from),
    to: formatOne(to),
  })
})

const patientsPanelSubtitle = computed(() => {
  if (search.value.trim()) {
    return uiText('Recherche dans tous les dossiers accessibles — toutes les dates et tous les services')
  }

  if (historyMode.value) {
    return uiText(
      auth.user?.role === 'RECEPTIONNISTE'
        ? 'Patients des autres réceptionnistes en attente du médecin — 24 heures'
        : 'Patients des réceptionnistes en attente du médecin — 24 heures',
    )
  }
  const cardLabel =
    selectedActivityCard.value === 'lab'
      ? uiText('Laboratoire')
      : selectedActivityCard.value === 'hospitalization'
        ? uiText('Hospitalisation')
        : selectedActivityCard.value === 'consultations'
          ? uiText('Consultations')
          : selectedActivityCard.value === 'surgery'
            ? uiText('Opérations')
            : selectedActivityCard.value === 'radio'
              ? uiText('Imagerie / Radiologie')
              : selectedActivityCard.value === 'echo'
                ? uiText('Échographie')
                : ''
  const scope = cardLabel
    ? cardLabel
    : auth.user?.role === 'RECEPTIONNISTE'
      ? uiText('Vos dossiers créés à la réception')
      : selectedReceptionistName.value
        ? translateTemplate('Dossiers enregistrés par {name}', { name: selectedReceptionistName.value })
        : uiText('Liste des dossiers créés à la réception')
  const servicePart = serviceFilter.value.trim()
    ? translateTemplate(' — {service}', {
        service: clinicServiceText(serviceFilter.value.trim()),
      })
    : ''
  const doctorPart = selectedDoctorName.value ? ` — ${selectedDoctorName.value}` : ''
  return (
    translateTemplate('{scope} — {date}{service}', {
      scope,
      date: listDateLabel.value,
      service: servicePart,
    }) + doctorPart
  )
})

const serviceFilterOptions = computed(() =>
  [...new Set(services.value.map((service) => canonicalReceptionServiceName(service.name)))],
)

const canExportPatients = computed(
  () => auth.user?.role === 'ADMIN' || auth.user?.role === 'GESTIONNAIRE',
)

function patientExportCaptionRows() {
  return [
    { label: uiText('Période'), value: listDateLabel.value },
    ...(selectedReceptionistName.value
      ? [{ label: uiText('Réceptionniste'), value: selectedReceptionistName.value }]
      : []),
    ...(selectedDoctorName.value
      ? [{ label: uiText('Médecin'), value: selectedDoctorName.value }]
      : []),
    ...(serviceFilter.value.trim()
      ? [{ label: uiText('Service'), value: clinicServiceText(serviceFilter.value.trim()) }]
      : []),
    ...(search.value.trim() ? [{ label: uiText('Recherche'), value: search.value.trim() }] : []),
    { label: uiText('Nombre de patients'), value: String(visiblePatients.value.filter((patient) => patient.active !== false).length) },
  ]
}

const PATIENT_EXPORT_TITLE = 'Patients enregistrés'

function patientExportSubtitle(): string | undefined {
  if (selectedReceptionistName.value) return undefined
  const names = receptionists.value.map((item) => item.name.trim()).filter(Boolean)
  const label = uiText('Tous les réceptionnistes')
  return names.length ? `${label} : ${names.join(', ')}` : label
}

type RegistrationSummaryLine = {
  group: DayClosureLineGroup
  service: string
  serviceName?: string
  operationName?: string | null
  doctorNames?: string[]
  doctorShares?: { name: string; shareFcfa: number; percent: number | null }[]
  qty: number
  amountFcfa: number
  doctorShareFcfa: number
  clinicShareFcfa: number
  doctorPercent: number | null
  operationPercent: number | null
}

function registrationDetailLabel(row: RegistrationSummaryLine): string {
  const serviceSource = (row.serviceName || row.service).trim()
  const service = clinicServiceText(serviceSource)
  const operation =
    row.group === 'operation' && row.operationName?.trim()
      ? clinicServiceText(row.operationName.trim())
      : ''
  // Tous les types de ligne : un montant médecin doit toujours montrer à qui il revient.
  const doctors = (row.doctorNames ?? [])
    .map((name) => name.trim().replace(/^dr\.?\s+/i, ''))
    .filter(Boolean)
    .map((name) => `Dr ${name}`)
  if (!doctors.length && row.doctorShareFcfa > 0) doctors.push(uiText('Médecin non renseigné'))
  const lines = [service, operation, ...doctors].filter(Boolean)
  return lines.join('\n')
}

function storedDoctorPercent(row: RegistrationSummaryLine): number | null {
  const percent = row.group === 'operation' ? row.operationPercent : row.doctorPercent
  return percent != null && percent > 0 ? percent : null
}

/** % médecins et % clinique d'une ligne : les deux font 100. */
function splitPercents(row: RegistrationSummaryLine): { doctor: number; clinic: number } | null {
  if (row.doctorShareFcfa <= 0 || row.amountFcfa <= 0) return null
  const stored = storedDoctorPercent(row)
  const doctor = stored ?? Math.round((row.doctorShareFcfa * 100) / row.amountFcfa)
  return { doctor, clinic: Math.max(0, 100 - doctor) }
}

function doctorShareLabel(row: RegistrationSummaryLine): string {
  if (row.doctorShareFcfa <= 0) return '—'
  const shares = (row.doctorShares ?? []).filter((entry) => entry.shareFcfa > 0)
  if (shares.length > 1) {
    return shares
      .map((entry) => {
        const name = entry.name.trim().replace(/^dr\.?\s+/i, '')
        const amount = formatFcfa(entry.shareFcfa)
        const share = entry.percent != null && entry.percent > 0 ? `${amount} (${entry.percent} %)` : amount
        return name ? `Dr ${name} : ${share}` : share
      })
      .join('\n')
  }
  const amount = formatFcfa(row.doctorShareFcfa)
  const split = splitPercents(row)
  return split ? `${amount} (${split.doctor} %)` : amount
}

function clinicShareLabel(row: RegistrationSummaryLine): string {
  const clinic = Math.max(0, row.clinicShareFcfa ?? row.amountFcfa - row.doctorShareFcfa)
  const amount = formatFcfa(clinic)
  const split = splitPercents(row)
  return split ? `${amount} (${split.clinic} %)` : amount
}

function footShareLabel(partFcfa: number, totalFcfa: number, complement: boolean): string {
  const amount = formatFcfa(partFcfa)
  if (partFcfa <= 0 || totalFcfa <= 0) return amount
  const doctorPercent = Math.round(
    ((complement ? totalFcfa - partFcfa : partFcfa) * 100) / totalFcfa,
  )
  const percent = complement ? Math.max(0, 100 - doctorPercent) : doctorPercent
  return `${amount} (${percent} %)`
}

const registrationExportColumns: ExportColumn<RegistrationSummaryLine>[] = [
  { header: 'Service', value: (row) => registrationDetailLabel(row), fontSize: 7 },
  { header: 'Quantité', value: (row) => row.qty },
  { header: 'Montant', value: (row) => formatFcfa(row.amountFcfa) },
  { header: '% des médecins', value: (row) => doctorShareLabel(row) },
  { header: '% clinique', value: (row) => clinicShareLabel(row) },
]

function registrationSectionFootRow(rows: RegistrationSummaryLine[]): ExportCell[] {
  const qty = rows.reduce((sum, row) => sum + row.qty, 0)
  const amountFcfa = rows.reduce((sum, row) => sum + row.amountFcfa, 0)
  const doctorShareFcfa = rows.reduce((sum, row) => sum + row.doctorShareFcfa, 0)
  const clinicShareFcfa = rows.reduce(
    (sum, row) => sum + (row.clinicShareFcfa ?? row.amountFcfa),
    0,
  )
  return [
    uiText('Sous-total'),
    qty,
    formatFcfa(amountFcfa),
    footShareLabel(doctorShareFcfa, amountFcfa, false),
    footShareLabel(clinicShareFcfa, amountFcfa, true),
  ]
}

/** Mêmes sections que le ticket de clôture : un tableau par type de prestation. */
function registrationExportSections(
  lines: RegistrationSummaryLine[],
): ExportSection<RegistrationSummaryLine>[] {
  const columns = registrationExportColumns.map((column) => ({
    ...column,
    header: uiText(column.header),
  }))
  const sections: ExportSection<RegistrationSummaryLine>[] = []

  for (const group of DAY_CLOSURE_GROUPS) {
    const rows = lines.filter((line) => line.group === group.id)
    if (!rows.length) continue
    const sectionColumns =
      group.id === 'operation'
        ? columns.map((column, index) =>
            index === 0 ? { ...column, header: uiText('Opération') } : column,
          )
        : columns
    sections.push({
      title: uiText(group.label),
      columns: sectionColumns,
      rows,
      footRow: registrationSectionFootRow(rows),
    })
  }

  if (sections.length) {
    sections.push({
      title: uiText('Total général'),
      columns,
      rows: [
        {
          group: 'other',
          service: uiText('Toutes sections'),
          qty: lines.reduce((sum, row) => sum + row.qty, 0),
          amountFcfa: lines.reduce((sum, row) => sum + row.amountFcfa, 0),
          doctorShareFcfa: lines.reduce((sum, row) => sum + row.doctorShareFcfa, 0),
          clinicShareFcfa: lines.reduce((sum, row) => sum + (row.clinicShareFcfa ?? row.amountFcfa), 0),
          doctorPercent: null,
          operationPercent: null,
        },
      ],
    })
  }
  return sections
}

/** Poste (Matin / Soir) déduit de l'ordre des connexions, quand une seule réceptionniste est concernée. */
type RegistrationSummary = { lines: RegistrationSummaryLine[]; shiftLabel: string | null }

async function loadRegistrationSummary(): Promise<RegistrationSummary> {
  let from = listFrom.value || todayInputValue()
  let to = listTo.value || from
  if (from > to) [from, to] = [to, from]

  const { data } = await api.get<{ lines: RegistrationSummaryLine[]; shiftLabel?: string | null }>(
    '/patients/registration-summary',
    {
      params: {
        q: search.value.trim() || undefined,
        from,
        to,
        createdById: canFilterByReceptionist.value
          ? filterReceptionistId.value || undefined
          : undefined,
        doctorId: canFilterByDoctor.value ? filterDoctorId.value || undefined : undefined,
        service: serviceFilter.value.trim() || undefined,
      },
    },
  )
  return {
    lines: Array.isArray(data?.lines) ? data.lines : [],
    shiftLabel: data?.shiftLabel ?? null,
  }
}

const exportingPatients = ref(false)

async function exportPatients(format: 'pdf' | 'excel' | 'word') {
  if (exportingPatients.value) return
  exportingPatients.value = true
  try {
    const summary = await loadRegistrationSummary()
    const sections = registrationExportSections(summary.lines)
    if (!sections.length) {
      showAlert('Aucune prestation à exporter sur cette période.', 'error')
      return
    }
    const options = {
      subtitle: patientExportSubtitle(),
      shiftLabel: summary.shiftLabel ? uiText(summary.shiftLabel) : null,
      captionRows: patientExportCaptionRows(),
      sections,
      orientation: 'portrait' as const,
      gridLines: true,
      fitSinglePage: true,
    }
    const title = uiText(PATIENT_EXPORT_TITLE)
    if (format === 'excel') exportTableExcel(title, [], [], options)
    else if (format === 'word') await exportTableWord(title, [], [], options)
    else exportTablePdf(title, [], [], options)
  } catch (error) {
    await showApiErrorModal(error, 'Impossible de générer l’export des enregistrements.')
  } finally {
    exportingPatients.value = false
  }
}

const isListDateToday = computed(() => {
  const today = todayInputValue()
  return listFrom.value === today && listTo.value === today
})

const hasAppliedListFilters = computed(
  () =>
    !isListDateToday.value ||
    search.value.trim() !== '' ||
    serviceFilter.value.trim() !== '' ||
    filterReceptionistId.value !== '' ||
    filterDoctorId.value !== '',
)

let resettingListFilters = false

/** Somme encaissée d'une carte, affichée sous le nombre de patients. */
function activityAmountHint(key: keyof NonNullable<ReceptionStats['activityAmountsFcfa']>) {
  const amount =
    key === 'radio'
      ? receptionRadioActivityAmountFcfa(stats.value.radioPatientsCount ?? 0)
      : (stats.value.activityAmountsFcfa?.[key] ?? 0)
  return `${formatFcfaCompact(amount)} ${currencyUnit()}`
}

function activityAmountKeyForCard(
  card: string,
): keyof NonNullable<ReceptionStats['activityAmountsFcfa']> | null {
  switch (card) {
    case 'lab':
      return 'exam'
    case 'hospitalization':
      return 'hospitalization'
    case 'consultations':
      return 'consultation'
    case 'surgery':
      return 'operation'
    case 'radio':
      return 'radio'
    case 'echo':
      return 'echo'
    default:
      return null
  }
}

function activityCardLabel(card: string): string {
  switch (card) {
    case 'lab':
      return 'Laboratoire'
    case 'hospitalization':
      return 'Hospitalisation'
    case 'consultations':
      return 'Consultations'
    case 'surgery':
      return 'Opérations'
    case 'radio':
      return 'Imagerie / Radiologie'
    case 'echo':
      return 'Échographie'
    default:
      return ''
  }
}

const dashboardStats = computed(() => {
  const selectedActivityKey = activityAmountKeyForCard(selectedActivityCard.value)
  const selectedActivityLabel = selectedActivityKey
    ? uiText(activityCardLabel(selectedActivityCard.value))
    : ''
  const selectedActivityAmount =
    selectedActivityKey === 'radio'
      ? receptionRadioActivityAmountFcfa(stats.value.radioPatientsCount ?? 0)
      : selectedActivityKey
        ? (stats.value.activityAmountsFcfa?.[selectedActivityKey] ?? 0)
        : null
  const selectedActivityDoctorShare = selectedActivityKey
    ? (stats.value.activityDoctorShareFcfa?.[selectedActivityKey] ?? 0)
    : null
  const selectedActivityClinicShare =
    selectedActivityAmount != null && selectedActivityDoctorShare != null
      ? Math.max(0, selectedActivityAmount - selectedActivityDoctorShare)
      : null
  const serviceHint = serviceFilter.value.trim()
    ? clinicServiceText(serviceFilter.value.trim())
    : ''
  const periodLabel = isListDateToday.value
    ? uiText("aujourd'hui")
    : listDateLabel.value
  const revenueScope = [
    selectedActivityLabel,
    !isListDateToday.value ? periodLabel : '',
    selectedReceptionistName.value,
    selectedDoctorName.value,
    serviceHint,
  ]
    .filter(Boolean)
    .join(' · ')
  const revenueLabel = revenueScope
    ? translateTemplate('Recettes · {scope}', { scope: revenueScope })
    : 'Recettes du jour'
  return [
  {
    id: 'radio',
    label: 'Imagerie / Radiologie',
    value: stats.value.radioPatientsCount ?? 0,
    hint: activityAmountHint('radio'),
    icon: ScanLine,
    variant: 'blue' as const,
    money: false,
    clickable: true,
  },
  {
    id: 'echo',
    label: 'Échographie',
    value: stats.value.echoPatientsCount ?? 0,
    hint: activityAmountHint('echo'),
    icon: Waves,
    variant: 'violet' as const,
    money: false,
    clickable: true,
  },
  {
    id: 'lab',
    label: 'Laboratoire',
    value: stats.value.examPatientsCount ?? 0,
    hint: activityAmountHint('exam'),
    icon: FlaskConical,
    variant: 'teal' as const,
    money: false,
    clickable: true,
  },
  {
    id: 'hospitalization',
    label: 'Hospitalisation',
    value: stats.value.hospitalizationPatientsCount ?? 0,
    hint: activityAmountHint('hospitalization'),
    icon: BedDouble,
    variant: 'rose' as const,
    money: false,
    clickable: true,
  },
  {
    id: 'consultations',
    label: 'Consultations',
    value: stats.value.consultationPatientsCount ?? 0,
    hint: activityAmountHint('consultation'),
    icon: Stethoscope,
    variant: 'blue' as const,
    money: false,
    clickable: true,
  },
  {
    id: 'surgery',
    label: 'Opérations',
    value: stats.value.surgeryPatientsCount ?? 0,
    hint: activityAmountHint('operation'),
    icon: Scissors,
    variant: 'amber' as const,
    money: false,
    clickable: true,
  },
  {
    id: 'revenue',
    label: revenueLabel,
    value: formatFcfaCompact(
      selectedActivityClinicShare ??
        stats.value.clinicShareFcfa ??
        stats.value.totalCollectedFcfa ??
        0,
    ),
    hint: 'Part de la clinique',
    icon: Banknote,
    variant: 'violet' as const,
    money: true,
    clickable: false,
  },
  {
    id: 'doctor-share',
    label: 'Part des médecins',
    value: formatFcfaCompact(
      selectedActivityDoctorShare ?? stats.value.doctorShareFcfa ?? 0,
    ),
    hint: selectedActivityLabel || 'Consultations et opérations',
    icon: Percent,
    variant: 'green' as const,
    money: true,
    clickable: false,
  },
]
})

let searchTimer: ReturnType<typeof setTimeout> | undefined

async function loadReceptionStats() {
  loadingStats.value = true
  try {
    let from = listFrom.value || todayInputValue()
    let to = listTo.value || from
    if (from > to) {
      ;[from, to] = [to, from]
    }
    const { data } = await api.get<ReceptionStats>('/patients/reception-stats', {
      params: {
        createdById: canFilterByReceptionist.value
          ? filterReceptionistId.value || undefined
          : undefined,
        doctorId: canFilterByDoctor.value ? filterDoctorId.value || undefined : undefined,
        service: serviceFilter.value.trim() || undefined,
        from,
        to,
      },
    })
    stats.value = data
  } finally {
    loadingStats.value = false
  }
}

async function onHospitalizationCollected() {
  await loadReceptionStats()
}

function formatCumulFilterDay(iso: string): string {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return iso
  return `${match[3]}-${match[2]}-${match[1]}`
}

function cumulFilterLines(): { label: string; value: string }[] {
  let from = listFrom.value || todayInputValue()
  let to = listTo.value || from
  if (from > to) [from, to] = [to, from]
  const fromLabel = formatCumulFilterDay(from)
  const toLabel = formatCumulFilterDay(to)
  const lines: { label: string; value: string }[] = [
    {
      label: 'Période',
      value: fromLabel === toLabel ? fromLabel : `${fromLabel} au ${toLabel}`,
    },
  ]
  const service = serviceFilter.value.trim()
  if (service) lines.push({ label: 'Service', value: service })
  if (selectedDoctorName.value) lines.push({ label: 'Médecin', value: selectedDoctorName.value })
  if (selectedReceptionistName.value) {
    lines.push({ label: 'Réceptionniste', value: selectedReceptionistName.value })
  }
  const query = search.value.trim()
  if (query) lines.push({ label: 'Recherche', value: query })
  return lines
}

type DayClosureStatus = {
  shiftLabel: string | null
  collectedFcfa: number
  expensesFcfa: number
  netFcfa: number
  closed: boolean
}

async function fetchDayClosure() {
  const { data } = await api.get<DayClosureStatus>('/cash-desk/day-closure')
  dayClosed.value = data.closed
  return data
}

async function loadDayClosure() {
  if (!isReceptionist.value) return
  try {
    await fetchDayClosure()
  } catch {
    // Le bouton reste actif : le serveur refuse une seconde clôture.
  }
}

/** Le cumul du jour sans filtre clôture la journée ; les autres sont de simples impressions. */
const printClosesDay = computed(
  () => isReceptionist.value && !dayClosed.value && !hasAppliedListFilters.value,
)

async function printCumulOrCloseDay() {
  if (closingDay.value) return
  if (printClosesDay.value && !(await closeReceptionDay())) return
  await printRegistrationCumul()
}

/** Vrai si la journée est clôturée, faux si annulé ou refusé. */
async function closeReceptionDay(): Promise<boolean> {
  closingDay.value = true
  try {
    // Montants relus au clic : ceux confirmés sont ceux qui seront figés.
    const snapshot = await fetchDayClosure()
    if (snapshot.closed) return true
    const confirmed = await confirmAppModal({
      type: 'WARNING',
      title: 'Clôturer la journée',
      message: translateTemplate(
        'Confirmer la clôture de la journée ? Encaissements : {collected} Dépenses : {expenses} Net à remettre : {net}{shiftHint} Remettez ensuite la caisse à la comptabilité.',
        {
          collected: formatFcfa(snapshot.collectedFcfa),
          expenses: formatFcfa(snapshot.expensesFcfa),
          net: formatFcfa(snapshot.netFcfa),
          shiftHint: snapshot.shiftLabel
            ? ` ${translateTemplate('Créneau : {slot}', { slot: snapshot.shiftLabel })}`
            : '',
        },
      ),
      confirmLabel: 'Clôturer',
      cancelLabel: 'Annuler',
    })
    if (!confirmed) return false
    ensurePrintWindow('80mm')
    await api.post('/cash-desk/day-closure')
    dayClosed.value = true
    return true
  } catch (error) {
    cancelPrintWindow()
    await showApiErrorModal(error, 'Impossible de clôturer la journée.')
    await loadDayClosure()
    return false
  } finally {
    closingDay.value = false
  }
}

async function printRegistrationCumul() {
  if (printingCumul.value) return
  printingCumul.value = true
  ensurePrintWindow('80mm')
  try {
    let from = listFrom.value || todayInputValue()
    let to = listTo.value || from
    if (from > to) [from, to] = [to, from]
    const { lines, shiftLabel } = await loadRegistrationSummary()
    const totalFcfa = lines.reduce((sum, line) => sum + line.amountFcfa, 0)
    const doctorShareFcfa = lines.reduce((sum, line) => sum + line.doctorShareFcfa, 0)
    const clinicShareFcfa = lines.reduce(
      (sum, line) => sum + (line.clinicShareFcfa ?? line.amountFcfa),
      0,
    )
    const qty = lines.reduce((sum, line) => sum + line.qty, 0)
    openPrintDocument(
      'Cumul',
      buildDayClosureReceiptHtml({
        businessDate: from,
        businessDateTo: to,
        closedAt: new Date().toISOString(),
        receptionistName: currentReceptionistName() || '—',
        receptionistUsername: auth.user?.username || null,
        shiftLabel,
        collectedFcfa: totalFcfa,
        expensesFcfa: 0,
        netFcfa: totalFcfa,
        visitsToday: qty,
        registeredToday: qty,
        reductionFcfa: 0,
        saleFcfa: totalFcfa,
        serviceLines: lines.map((line) => ({
          label: line.service,
          qty: line.qty,
          totalFcfa: line.amountFcfa,
          group: line.group,
        })),
        filterLines: cumulFilterLines(),
        doctorShareFcfa,
        clinicShareFcfa,
      }),
      { pageSize: '80mm', thermalTight: true },
    )
  } catch (error) {
    cancelPrintWindow()
    await showApiErrorModal(error, "Impossible d'imprimer le cumul.")
  } finally {
    printingCumul.value = false
  }
}

function toggleColleagueHistory() {
  historyMode.value = !historyMode.value
  if (historyMode.value) selectedActivityCard.value = ''
  void loadPatients()
}

async function loadPatients() {
  const query = search.value.trim()
  loadingPatients.value = true
  try {
    let from = listFrom.value || todayInputValue()
    let to = listTo.value || from
    if (!historyMode.value && from > to) {
      ;[from, to] = [to, from]
      listFrom.value = from
      listTo.value = to
    }
    const params = buildReceptionPatientListParams({
      search: query,
      historyMode: historyMode.value,
      from,
      to,
      createdById: canFilterByReceptionist.value
        ? filterReceptionistId.value || undefined
        : undefined,
      doctorId: canFilterByDoctor.value ? filterDoctorId.value || undefined : undefined,
      service: canonicalReceptionServiceName(serviceFilter.value),
    })
    const { data } = await api.get('/patients', { params })
    patients.value = sortPatientsNewestFirst(data)
  } finally {
    loadingPatients.value = false
  }
}

async function loadReceptionists() {
  if (!canFilterByReceptionist.value) {
    receptionists.value = []
    return
  }
  try {
    const { data } = await api.get<{ id: string; name: string }[]>('/patients/receptionists')
    receptionists.value = Array.isArray(data) ? data : []
  } catch {
    receptionists.value = []
  }
}

async function loadDoctors() {
  try {
    const { data } = await api.get('/visits/doctors')
    doctors.value = Array.isArray(data) ? data : []
    syncDoctorForService('form')
    syncDoctorForService('edit')
  } catch {
    doctors.value = []
  }
}

async function loadServices() {
  try {
    const { data } = await api.get<ServiceOption[]>('/visits/external-services')
    services.value = Array.isArray(data) ? data : []
    if (!form.value.service) form.value.service = services.value[0]?.name ?? ''
    syncDoctorForService('form')
  } catch {
    services.value = []
  }
}

async function refreshAll() {
  await Promise.all([
    loadReceptionists(),
    loadPatients(),
    loadReceptionStats(),
    loadDayClosure(),
    loadDoctors(),
    loadServices(),
  ])
}

function resetForm() {
  form.value = {
    fullName: '',
    age: '',
    ageUnit: 'YEARS',
    phone: '',
    service: services.value[0]?.name ?? '',
    gender: 'F',
    category: 'STANDARD',
    doctorId: '',
    treatingDoctorId: '',
    consultationAmount: '',
    reduction: '0',
    sessionsCount: '1',
    sessionPrice: '',
  }
  formReductionPercent.value = ''
  syncDoctorForService('form')
}

async function refreshReconsultFee() {
  const patient = selectedPatient.value
  if (!patient?.id || !reconsultForm.value.doctorId) {
    renewalPreview.value = null
    return
  }

  loadingRenewalPreview.value = true
  try {
    const { data } = await api.get<ConsultationRenewalPreview>(
      `/patients/${patient.id}/consultation-fee`,
      {
        params: {
          doctorId: reconsultForm.value.doctorId,
          amount: reconsultForm.value.consultationAmount || undefined,
        },
      },
    )
    renewalPreview.value = data
    reconsultForm.value.consultationAmount = String(data.amountFcfa)
  } catch {
    renewalPreview.value = null
    applyDoctorBillingDefaults('reconsult')
  } finally {
    loadingRenewalPreview.value = false
  }
}

function syncDoctorForService(target: 'form' | 'edit') {
  const state = target === 'form' ? form.value : editForm.value
  const allowed = target === 'form' ? formServiceDoctors.value : editServiceDoctors.value
  if (!allowed.length) {
    if (target === 'form') state.doctorId = ''
    if (state.treatingDoctorId && !findDoctor(state.treatingDoctorId)) state.treatingDoctorId = ''
    return
  }
  if (!allowed.some((doctor) => doctor.id === state.doctorId)) {
    state.doctorId = target === 'form' ? (allowed[0]?.id ?? '') : ''
  }
  if (state.treatingDoctorId && !allowed.some((doctor) => doctor.id === state.treatingDoctorId)) {
    state.treatingDoctorId = ''
  }
}

function syncDoctorForReconsultation() {
  const allowed = reconsultServiceDoctors.value
  if (!allowed.length) {
    reconsultForm.value.doctorId = ''
    if (reconsultForm.value.treatingDoctorId && !findDoctor(reconsultForm.value.treatingDoctorId)) {
      reconsultForm.value.treatingDoctorId = ''
    }
    return
  }
  if (!allowed.some((doctor) => doctor.id === reconsultForm.value.doctorId)) {
    reconsultForm.value.doctorId = allowed[0]?.id ?? ''
  }
  if (reconsultForm.value.treatingDoctorId && !allowed.some((doctor) => doctor.id === reconsultForm.value.treatingDoctorId)) {
    reconsultForm.value.treatingDoctorId = ''
  }
}

function applyDoctorBillingDefaults(target: 'form' | 'edit' | 'reconsult') {
  if (target === 'form' || target === 'edit') syncDoctorForService(target)
  if (target === 'reconsult') syncDoctorForReconsultation()
  if (target === 'form') {
    const doctor = findDoctor(form.value.doctorId)
    if (isExemptCategory(form.value.category)) {
      form.value.consultationAmount = '0'
      form.value.reduction = '0'
      formReductionPercent.value = ''
      return
    }
    if (formIsKine.value) {
      form.value.sessionPrice = String(defaultKineSessionPriceForDoctor(doctor))
      if (!form.value.sessionsCount.trim()) form.value.sessionsCount = '1'
      return
    }
    if (doctorShowsFixedConsultationPrice(doctor)) {
      form.value.consultationAmount = String(defaultConsultationAmountForDoctor(doctor))
      return
    }
    if (doctorNeedsConsultationAmountInput(doctor)) {
      form.value.consultationAmount = ''
      return
    }
    form.value.consultationAmount = '0'
    form.value.reduction = '0'
    formReductionPercent.value = ''
    return
  }
  if (target === 'edit') {
    if (selectedPatient.value?.waitingVisit?.billingKind === 'exam') return
    const doctor = findDoctor(editForm.value.doctorId)
    const pricedId = doctor?.id ?? ''
    const doctorChanged = pricedId !== lastPricedEditDoctorId
    if (!doctor) {
      if (doctorChanged) {
        editForm.value.consultationAmount = ''
        editForm.value.reduction = '0'
        editReductionPercent.value = ''
        lastPricedEditDoctorId = ''
      }
      return
    }
    if (!doctorChanged && editForm.value.consultationAmount.trim()) return
    lastPricedEditDoctorId = doctor.id
    if (isExemptCategory(editForm.value.category)) {
      editForm.value.consultationAmount = '0'
      editForm.value.reduction = '0'
      editReductionPercent.value = ''
      return
    }
    if (doctorShowsFixedConsultationPrice(doctor)) {
      editForm.value.consultationAmount = String(defaultConsultationAmountForDoctor(doctor))
    } else if (doctorNeedsConsultationAmountInput(doctor)) {
      if (doctorChanged) {
        editForm.value.consultationAmount = ''
        editForm.value.reduction = '0'
        editReductionPercent.value = ''
      }
    } else {
      editForm.value.consultationAmount = '0'
      editForm.value.reduction = '0'
      editReductionPercent.value = ''
    }
    const nextAmount = Number(editForm.value.consultationAmount) || 0
    if ((Number(editForm.value.reduction) || 0) > nextAmount) {
      editForm.value.reduction = '0'
      editReductionPercent.value = ''
    } else if (doctorChanged) {
      syncEditReductionPercent()
    }
    return
  }
  const doctor = findDoctor(reconsultForm.value.doctorId)
  if (isExemptCategory(reconsultForm.value.category)) {
    reconsultForm.value.consultationAmount = '0'
    reconsultForm.value.reduction = '0'
    reconsultReductionPercent.value = ''
    return
  }
  if (reconsultIsKine.value) {
    reconsultForm.value.sessionPrice = String(defaultKineSessionPriceForDoctor(doctor))
    if (!reconsultForm.value.sessionsCount.trim()) reconsultForm.value.sessionsCount = '1'
    return
  }
  if (doctorShowsFixedConsultationPrice(doctor)) {
    reconsultForm.value.consultationAmount = String(defaultConsultationAmountForDoctor(doctor))
    return
  }
  if (doctorNeedsConsultationAmountInput(doctor)) {
    reconsultForm.value.consultationAmount = ''
    return
  }
  reconsultForm.value.consultationAmount = '0'
}

function applyCategoryBillingDefaults(target: 'form' | 'edit' | 'reconsult') {
  const state = target === 'form' ? form.value : (target === 'edit' ? editForm.value : reconsultForm.value)
  if (isExemptCategory(state.category)) {
    state.consultationAmount = '0'
    state.reduction = '0'
    if (target === 'form') formReductionPercent.value = ''
    else if (target === 'edit') editReductionPercent.value = ''
    else reconsultReductionPercent.value = ''
  }
  if (target !== 'reconsult') {
    applyDoctorBillingDefaults(target)
  }
}

async function openModal() {
  await loadServices()
  resetForm()
  showModal.value = true
}

function closeModal() {
  showModal.value = false
  resetForm()
}

function getDoctorName(doctorId: string) {
  const doctor = doctors.value.find((d) => d.id === doctorId)
  return doctor ? `Dr ${fullName(doctor.firstName, doctor.lastName)}` : '—'
}

async function printReceipt(r: ReceiptData) {
  // Impression via navigateur + pilote Windows
  openPrintDocument(translateTemplate('Reçu {code}', { code: r.patientCode }), buildConsultationReceiptHtml(r), {
    pageSize: '80mm',
    autoPrint: true,
    thermalTight: true,
  })
}

async function printDetailReceipt(
  detail: PatientDetail,
  listPayment?: Patient['consultationPayment'],
) {
  const visit = detail.waitingVisit
  const payment = detail.consultationPayment ?? listPayment ?? null

  if (!visit && !payment) {
    cancelPrintWindow()
    showAlert(
      'Aucune consultation en cours à imprimer. Ouvrez le dossier, vérifiez le médecin et le montant, puis enregistrez à nouveau.',
      'error',
    )
    return
  }

  const reduction = Math.max(0, visit?.reductionFcfa ?? 0)
  const feeFromVisit =
    Number(visit?.consultationFeeFcfa) || Number(visit?.consultationAmountFcfa) || 0
  const invoiceNet = Number(visit?.totalFcfa) || Number(payment?.amountFcfa) || 0
  const amount = feeFromVisit > 0 ? feeFromVisit : invoiceNet > 0 ? invoiceNet + reduction : 0
  const total = invoiceNet > 0 ? invoiceNet : Math.max(0, amount - reduction)
  const exempt = isExemptCategory(detail.category ?? 'STANDARD')

  if (amount <= 0 && total <= 0 && !exempt) {
    cancelPrintWindow()
    showAlert('Aucun montant de consultation à imprimer.', 'error')
    return
  }

  const doctorName = visit?.doctor
    ? `Dr ${fullName(visit.doctor.firstName, visit.doctor.lastName)}`
    : '—'

  const invoiceNumber = visit?.invoiceNumber ?? payment?.invoiceNumber ?? undefined

  await printReceipt({
    patientCode: detail.code,
    patientName: fullName(detail.firstName, detail.lastName),
    doctorName,
    amount: exempt ? 0 : amount,
    reduction: exempt ? 0 : reduction,
    total: exempt ? 0 : total,
    invoiceNumber,
    date: payment?.paidAt
      ? new Date(payment.paidAt).toLocaleString('fr-FR')
      : new Date().toLocaleString('fr-FR'),
    age: detail.age,
    ageUnit: normalizePatientAgeUnit(detail.ageUnit),
    gender: detail.gender,
    phone: detail.phone,
    processedBy: currentReceptionistName(),
    isKinesitherapie: isKinesitherapieServiceName(
      visit?.serviceName || detail.service || '',
    ),
  })
}

async function createPatientAndVisit() {
  const validationIssues = collectNewPatientValidationErrors()
  if (validationIssues.length) {
    await showValidationErrorModal(validationIssues)
    return
  }
  clearAlert()
  reservePrintWindow('80mm')
  submitting.value = true
  try {
    const { firstName, lastName } = formParsedName.value
    const amount = formEffectiveAmount.value
    const reduction = formBillingExempt.value ? 0 : formReduction.value
    const total = formBillingExempt.value ? 0 : formTotal.value

    const { data } = await api.post<{
      patient: Patient
      invoiceNumber?: string | null
      totalFcfa: number
      billingDeferred?: boolean
      linkedExistingDossier?: boolean
    }>('/patients/register-consultation', {
      firstName,
      lastName,
      age: formAge.value ?? undefined,
      ageUnit: form.value.ageUnit,
      phone: form.value.phone.trim() || undefined,
      service: form.value.service || undefined,
      gender: form.value.gender,
      category: 'STANDARD',
      doctorId: form.value.doctorId,
      treatingDoctorId: form.value.treatingDoctorId || null,
      consultationAmountFcfa: formBillingExempt.value ? 0 : amount,
      reductionFcfa: reduction,
      ...(formIsKine.value
        ? {
            sessionsCount: formSessionsCount.value,
            sessionPriceFcfa: formBillingExempt.value ? 0 : formSessionPrice.value,
          }
        : {}),
    })

    const patient = data.patient
    await printReceipt({
      patientCode: patient.code,
      patientName: fullName(patient.firstName, patient.lastName),
      doctorName: getDoctorName(form.value.doctorId),
      amount,
      reduction,
      total,
      invoiceNumber: data.invoiceNumber
        ?? (formBillingExempt.value
          ? uiText('Exonéré')
          : data.billingDeferred
            ? uiText('Facturation différée')
            : undefined),
      date: new Date().toLocaleString('fr-FR'),
      age: formAge.value,
      ageUnit: form.value.ageUnit,
      gender: form.value.gender,
      phone: form.value.phone.trim() || undefined,
      processedBy: currentReceptionistName(),
      isKinesitherapie: isKinesitherapieServiceName(form.value.service),
    })
    showAlert(
      translateTemplate(
        data.linkedExistingDossier
          ? 'Dossier {code} rouvert — {name} : historique complet transmis au médecin.'
          : 'Dossier {code} enregistré — {name} est en attente de consultation.',
        {
          code: patient.code,
          name: fullName(patient.firstName, patient.lastName),
        },
      ),
    )
    closeModal()
    listFrom.value = todayInputValue()
    listTo.value = todayInputValue()
    await refreshAll()
  } catch (error) {
    cancelPrintWindow()
    await showApiErrorModal(error, 'Erreur lors de la création du dossier.')
  } finally {
    submitting.value = false
  }
}

async function loadPatientDetail(patientId: string) {
  const { data } = await api.get<PatientDetail>(`/patients/${patientId}`)
  return data
}

function printPatientReceipt(patient: Patient) {
  if (printingPatientId.value) return
  clearAlert()
  printingPatientId.value = patient.id
  reservePrintWindow('80mm')
  loadPatientDetail(patient.id)
    .then((detail) => printDetailReceipt(detail, patient.consultationPayment))
    .catch(() => {
      cancelPrintWindow()
      showAlert('Impossible d\'imprimer le reçu.', 'error')
    })
    .finally(() => {
      printingPatientId.value = null
    })
}

async function deletePatient(patient: Patient) {
  const patientName = fullName(patient.firstName, patient.lastName)
  const confirmed = await confirmAppModal({
    type: 'DELETE',
    title: uiText('Supprimer le patient (admin)'),
    message: translateTemplate(
      'Supprimer le dossier {code} — {name} ? Visites, consultations et documents liés seront supprimés. La somme déjà encaissée sera aussi retirée du solde. Cette action est irréversible.',
      { code: patient.code, name: patientName },
    ),
    confirmLabel: uiText('Supprimer'),
  })
  if (!confirmed) return

  togglingPatientId.value = patient.id
  clearAlert()
  try {
    await api.delete(`/patients/${patient.id}`)
    showAlert(translateTemplate('Dossier {code} supprimé.', { code: patient.code }))
    await refreshAll()
  } catch (error: unknown) {
    await showApiErrorModal(error, 'Impossible de supprimer ce patient.')
  } finally {
    togglingPatientId.value = null
  }
}

function assignEditForm(detail: PatientDetail) {
  const visit = detail.waitingVisit
  const recordedAmount = visit?.consultationAmountFcfa
  const recordedService = detail.service?.trim() || visit?.serviceName?.trim() || ''
  lastPricedEditDoctorId = visit?.doctorId ?? ''
  editForm.value = {
    fullName: joinPatientFullName(detail.firstName, detail.lastName),
    age: detail.age != null ? String(detail.age) : '',
    ageUnit: normalizePatientAgeUnit(detail.ageUnit),
    phone: detail.phone ?? '',
    service: recordedService,
    gender: detail.gender ?? 'F',
    category: detail.category ?? 'STANDARD',
    doctorId: visit?.doctorId ?? '',
    treatingDoctorId: detail.treatingDoctorId ?? '',
    consultationAmount: recordedAmount != null ? String(recordedAmount) : '',
    reduction: visit?.reductionFcfa != null ? String(visit.reductionFcfa) : '0',
  }
  syncEditReductionPercent()
}

async function openEditModal(patient: Patient) {
  loadingEdit.value = true
  showEditModal.value = true
  hydratingEditForm = true
  try {
    await loadServices()
    const detail = await loadPatientDetail(patient.id)
    selectedPatient.value = detail
    assignEditForm(detail)
    await nextTick()
  } catch {
    showAlert('Impossible de charger le dossier patient.', 'error')
    closeEditModal()
  } finally {
    hydratingEditForm = false
    loadingEdit.value = false
  }
}

function resetEditForm() {
  if (!selectedPatient.value) return
  hydratingEditForm = true
  assignEditForm(selectedPatient.value)
  void nextTick(() => {
    hydratingEditForm = false
  })
}

function syncEditReductionPercent() {
  const match = matchReceptionReductionPercent(
    editEffectiveAmount.value,
    Number(editForm.value.reduction) || 0,
  )
  editReductionPercent.value = match != null ? String(match) : ''
}

function closeEditModal() {
  showEditModal.value = false
  selectedPatient.value = null
  editReductionPercent.value = ''
  lastPricedEditDoctorId = ''
}

function openReconsultModal(patient: Patient) {
  selectedPatient.value = patient
  reconsultForm.value = {
    fullName: joinPatientFullName(patient.firstName, patient.lastName),
    age: String(patient.age ?? ''),
    ageUnit: normalizePatientAgeUnit(patient.ageUnit) as PatientAgeUnit,
    phone: patient.phone ?? '',
    service: patient.service ?? '',
    gender: patient.gender ?? 'F',
    category: patient.category ?? 'STANDARD',
    doctorId: doctors.value[0]?.id ?? '',
    treatingDoctorId: patient.treatingDoctorId ?? '',
    consultationAmount: '',
    reduction: '0',
    sessionsCount: '1',
    sessionPrice: '',
  }
  reconsultReductionPercent.value = ''
  renewalPreview.value = null
  applyDoctorBillingDefaults('reconsult')
  showReconsultModal.value = true
  void refreshReconsultFee()
}

function closeReconsultModal() {
  showReconsultModal.value = false
  selectedPatient.value = null
  reconsultForm.value = {
    fullName: '',
    age: '',
    ageUnit: 'YEARS',
    phone: '',
    service: '',
    gender: 'F',
    category: 'STANDARD',
    doctorId: '',
    treatingDoctorId: '',
    consultationAmount: '',
    reduction: '0',
    sessionsCount: '1',
    sessionPrice: '',
  }
  reconsultReductionPercent.value = ''
  renewalPreview.value = null
}

async function submitReconsultation() {
  if (!selectedPatient.value) return
  const validationIssues = collectReconsultValidationErrors()
  if (validationIssues.length) {
    await showValidationErrorModal(validationIssues)
    return
  }
  clearAlert()
  reservePrintWindow('80mm')
  submittingReconsult.value = true
  try {
    const patient = selectedPatient.value
    const exempt = Boolean(patient.category && isExemptCategory(patient.category))
    const amount =
      renewalPreview.value?.amountFcfa ??
      (exempt
        ? 0
        : resolveConsultationAmountForDoctor(
            reconsultDoctor.value,
            Number(reconsultForm.value.consultationAmount) || 0,
          ))

    const reduction =
      exempt || renewalPreview.value?.withinValidity ? 0 : reconsultReduction.value

    const { data } = await api.post<{
      invoiceNumber?: string | null
      totalFcfa?: number
      billingDeferred?: boolean
      renewalHint?: string
    }>('/visits', {
      patientId: patient.id,
      doctorId: reconsultForm.value.doctorId,
      service: reconsultForm.value.service,
      consultationAmountFcfa: amount,
      reductionFcfa: reduction,
    })
    const hint = data.renewalHint
    const patientName = fullName(patient.firstName, patient.lastName)
    const total = data.totalFcfa ?? (exempt ? 0 : Math.max(0, amount - reduction))
    await printReceipt({
      patientCode: patient.code,
      patientName,
      doctorName: getDoctorName(reconsultForm.value.doctorId),
      amount: exempt ? 0 : amount,
      reduction: exempt ? 0 : reduction,
      total: exempt ? 0 : total,
      invoiceNumber: data.invoiceNumber
        ?? (exempt
          ? uiText('Exonéré')
          : data.billingDeferred
            ? uiText('Facturation différée')
            : undefined),
      date: new Date().toLocaleString('fr-FR'),
      age: patient.age,
      ageUnit: normalizePatientAgeUnit(patient.ageUnit),
      gender: patient.gender,
      phone: patient.phone ?? undefined,
      processedBy: currentReceptionistName(),
      isKinesitherapie: isKinesitherapieServiceName(reconsultForm.value.service),
    })
    showAlert(
      hint
        ? translateTemplate('{name} remis en consultation — {hint}', {
            name: patientName,
            hint: uiText(hint),
          })
        : translateTemplate('{name} remis en consultation.', { name: patientName }),
    )
    closeReconsultModal()
    await refreshAll()
  } catch (error) {
    cancelPrintWindow()
    await showApiErrorModal(error, 'Impossible de créer la reconsultation.')
  } finally {
    submittingReconsult.value = false
  }
}

async function saveEdit() {
  if (!selectedPatient.value) return
  const validationIssues = isReceptionist.value
    ? collectReceptionistEditValidationErrors()
    : collectEditPatientValidationErrors()
  if (validationIssues.length) {
    await showValidationErrorModal(validationIssues)
    return
  }
  clearAlert()
  savingEdit.value = true
  try {
    const { firstName, lastName } = editParsedName.value
    if (isReceptionist.value) {
      await api.patch(`/patients/${selectedPatient.value.id}`, {
        firstName,
        lastName,
        age: editAge.value ?? undefined,
        ageUnit: editForm.value.ageUnit,
        phone: editForm.value.phone.trim(),
        service: editForm.value.service,
        doctorId: editForm.value.doctorId || undefined,
      })
      showAlert(translateTemplate('Dossier {code} mis à jour.', { code: selectedPatient.value.code }))
      closeEditModal()
      await refreshAll()
      return
    }
    const amount = editEffectiveAmount.value
    const reduction = editBillingExempt.value ? 0 : editReduction.value
    const { data } = await api.patch(`/patients/${selectedPatient.value.id}`, {
      firstName,
      lastName,
      age: editAge.value ?? undefined,
      ageUnit: editForm.value.ageUnit,
      phone: editForm.value.phone.trim() || undefined,
      service: editForm.value.service || undefined,
      gender: editForm.value.gender,
      category: 'STANDARD',
      treatingDoctorId: editForm.value.treatingDoctorId || null,
      ...(editHasConsultation.value
        ? {
            doctorId: editForm.value.doctorId,
            consultationAmountFcfa: amount || undefined,
            reductionFcfa: reduction,
          }
        : {}),
    })
    showAlert(translateTemplate('Dossier {code} mis à jour.', { code: data.code }))
    closeEditModal()
    await refreshAll()
  } catch (error: unknown) {
    await showApiErrorModal(error, 'Erreur lors de la modification du dossier.')
  } finally {
    savingEdit.value = false
  }
}

function clearSearch() {
  search.value = ''
  loadPatients()
}

function resetListDateToToday() {
  const today = todayInputValue()
  listFrom.value = today
  listTo.value = today
}

function clearListFilters() {
  resettingListFilters = true
  clearTimeout(searchTimer)
  const today = todayInputValue()
  listFrom.value = today
  listTo.value = today
  search.value = ''
  serviceFilter.value = ''
  filterReceptionistId.value = ''
  filterDoctorId.value = ''
  historyMode.value = false
  void nextTick(() => {
    resettingListFilters = false
    void loadPatients()
    void loadReceptionStats()
  })
}

watch(search, () => {
  if (resettingListFilters) return
  if (search.value.trim()) selectedActivityCard.value = ''
  clearTimeout(searchTimer)
  searchTimer = setTimeout(loadPatients, 300)
})

watch([listFrom, listTo], () => {
  if (resettingListFilters) return
  loadPatients()
  loadReceptionStats()
})

watch(serviceFilter, () => {
  if (resettingListFilters) return
  loadPatients()
  loadReceptionStats()
})

watch(filterReceptionistId, () => {
  if (resettingListFilters) return
  loadPatients()
  loadReceptionStats()
})

watch(filterDoctorId, () => {
  if (resettingListFilters) return
  loadPatients()
  loadReceptionStats()
})

watch(() => form.value.service, () => {
  syncDoctorForService('form')
  applyDoctorBillingDefaults('form')
})
watch(() => editForm.value.service, () => {
  if (hydratingEditForm) return
  syncDoctorForService('edit')
  applyDoctorBillingDefaults('edit')
})
watch(() => reconsultForm.value.service, () => {
  syncDoctorForReconsultation()
  applyDoctorBillingDefaults('reconsult')
})
watch(() => form.value.category, () => applyCategoryBillingDefaults('form'))
watch(() => editForm.value.category, () => {
  if (hydratingEditForm) return
  applyCategoryBillingDefaults('edit')
})
watch(() => reconsultForm.value.category, () => applyCategoryBillingDefaults('reconsult'))
watch(() => form.value.doctorId, () => applyDoctorBillingDefaults('form'))
watch(() => editForm.value.doctorId, () => {
  if (hydratingEditForm) return
  applyDoctorBillingDefaults('edit')
})
watch(() => reconsultForm.value.doctorId, () => {
  applyDoctorBillingDefaults('reconsult')
  void refreshReconsultFee()
})

onMounted(() => {
  void refreshAll()
})
onUnmounted(clearAlert)
</script>

<template>
  <div class="reception-dashboard">
    <section class="dashboard-sticky">
      <UiPageHeader
        title="Dashboard"
        subtitle="Vue d'ensemble et enregistrement des patients"
        :icon="LayoutDashboard"
      >
        <template #actions>
          <UiButton
            variant="outline"
            :icon="Scissors"
            @click="router.push('/reception/operations')"
          >
            {{ uiText('Opérations') }}
          </UiButton>
          <UiButton
            variant="dark"
            :icon="printClosesDay ? Lock : Printer"
            :loading="printingCumul || closingDay"
            @click="printCumulOrCloseDay"
          >
            {{ uiText(printClosesDay ? 'Clôturer la journée' : 'Imprimer cumul') }}
          </UiButton>
          <UiButton
            variant="primary"
            :icon="BedDouble"
            @click="selectReceptionTab('hospitalized')"
          >
            {{ uiText('Hospitalisation') }}
          </UiButton>
        </template>
      </UiPageHeader>

      <div
        class="reception-page-tabs"
        role="tablist"
        :aria-label="uiText('Sections réception')"
      >
        <button
          v-for="tab in receptionTabs"
          :key="tab.id"
          type="button"
          role="tab"
          class="reception-page-tabs__btn"
          :class="{ 'reception-page-tabs__btn--active': activeReceptionTab === tab.id }"
          :aria-selected="activeReceptionTab === tab.id"
          @click="selectReceptionTab(tab.id)"
        >
          <component :is="tab.icon" :size="16" />
          {{ tab.label }}
        </button>
      </div>

      <DoctorSharesReceivablePanel
        v-if="canSeeDoctorSharesTab && activeReceptionTab === 'doctor-shares'"
      />

      <template v-if="activeReceptionTab === 'enregistrement'">
      <UiAlert v-if="message" :type="messageType" :message="message" class="page-alert" />

      <div class="stats-grid" :class="{ 'stats-grid--loading': loadingStats }">
        <component
          :is="item.clickable ? 'button' : 'article'"
          v-for="item in dashboardStats"
          :key="item.id"
          class="dash-stat card-accent card-accent--green"
          :class="[
            `dash-stat--${item.variant}`,
            {
              'dash-stat--link': item.clickable,
              'dash-stat--active': item.clickable && selectedActivityCard === item.id,
            },
          ]"
          :type="item.clickable ? 'button' : undefined"
          :title="item.clickable ? uiText('Voir la liste') : undefined"
          @click="item.clickable ? openDashboardStat(item.id) : undefined"
        >
          <div class="dash-stat__icon">
            <component :is="item.icon" :size="14" />
          </div>
          <div class="dash-stat__body">
            <span class="dash-stat__label">{{ uiText(item.label) }}</span>
            <strong class="dash-stat__value">
              {{ item.value }}
              <small v-if="item.money" class="dash-stat__unit">{{ currencyUnit() }}</small>
            </strong>
            <span class="dash-stat__hint">{{ uiText(item.hint) }}</span>
          </div>
        </component>
      </div>

      <div class="patients-panel-sticky">
        <div class="table-toolbar">
          <div class="table-toolbar__top">
            <div class="table-toolbar__title">
              <h3>{{ uiText('Patients enregistrés') }}</h3>
              <p>{{ patientsPanelSubtitle }}</p>
            </div>
          </div>

          <div class="table-toolbar__filters">
            <div class="date-range-filter">
              <label class="date-filter">
                <span class="date-filter__label">{{ uiText('Du') }}</span>
                <input
                  v-model="listFrom"
                  type="date"
                  class="date-filter__input"
                  :max="listTo || undefined"
                  :disabled="historyMode || Boolean(search.trim())"
                  :aria-label="uiText('Du')"
                />
              </label>
              <label class="date-filter">
                <span class="date-filter__label">{{ uiText('Au') }}</span>
                <input
                  v-model="listTo"
                  type="date"
                  class="date-filter__input"
                  :min="listFrom || undefined"
                  :disabled="historyMode || Boolean(search.trim())"
                  :aria-label="uiText('Au')"
                />
              </label>
              <button
                v-if="!search.trim() && !isListDateToday"
                type="button"
                class="date-filter__today"
                @click="resetListDateToToday"
              >
                {{ uiText("Aujourd'hui") }}
              </button>
              <button
                v-if="hasAppliedListFilters"
                type="button"
                class="date-filter__today date-filter__clear"
                @click="clearListFilters"
              >
                {{ uiText('Annuler les filtres') }}
              </button>
            </div>

            <label v-if="canFilterByReceptionist" class="receptionist-filter">
              <span class="date-filter__label">{{ uiText('Réceptionniste') }}</span>
              <select
                v-model="filterReceptionistId"
                class="receptionist-filter__select"
                :disabled="Boolean(search.trim())"
              >
                <option value="">{{ uiText('Tous les réceptionnistes') }}</option>
                <option v-for="item in receptionists" :key="item.id" :value="item.id">
                  {{ item.name }}
                </option>
              </select>
            </label>

            <label v-if="canFilterByDoctor" class="receptionist-filter">
              <span class="date-filter__label">{{ uiText('Médecin') }}</span>
              <select
                v-model="filterDoctorId"
                class="receptionist-filter__select"
                :disabled="Boolean(search.trim())"
              >
                <option value="">{{ uiText('Tous les médecins') }}</option>
                <option v-for="doctor in sortedDoctors" :key="doctor.id" :value="doctor.id">
                  {{ fullName(doctor.firstName, doctor.lastName) }}
                </option>
              </select>
            </label>

            <div class="table-toolbar__search">
              <div class="search-compact">
                <Search :size="16" class="search-compact__icon" />
                <input
                  v-model="search"
                  type="search"
                  class="search-compact__input"
                  :placeholder="uiText('Rechercher par matricule, nom ou téléphone…')"
                  @keydown.enter.prevent="loadPatients"
                />
                <button
                  v-if="search"
                  type="button"
                  class="search-compact__clear"
                  :aria-label="uiText('Effacer la recherche')"
                  @click="clearSearch"
                >
                  <X :size="14" />
                </button>
              </div>
              <span class="search-count">{{ searchLabel }}</span>
            </div>

            <div class="table-toolbar__actions">
              <UiButton
                v-if="canSeeColleagueHistory && !historyMode"
                variant="outline"
                :icon="History"
                @click="toggleColleagueHistory"
              >
                Historique
              </UiButton>
              <UiButton
                v-if="canSeeColleagueHistory && historyMode"
                variant="secondary"
                @click="toggleColleagueHistory"
              >
                Mes dossiers
              </UiButton>
              <ExportButtons
                v-if="canExportPatients && !historyMode && !search.trim()"
                :disabled="loadingPatients || exportingPatients || !patients.length"
                @pdf="exportPatients('pdf')"
                @excel="exportPatients('excel')"
                @word="exportPatients('word')"
              />
              <UiButton variant="primary" class="table-toolbar__new" @click="openModal">
                Nouveau
              </UiButton>
            </div>
          </div>
        </div>
      </div>
      </template>
    </section>

    <section v-if="isHospitalisationTab" class="dashboard-body dashboard-body--hospitalisation">
      <HospitalisationView embedded @collected="onHospitalizationCollected" />
    </section>

    <section
      v-if="activeReceptionTab === 'enregistrement'"
      id="patients-registered-list"
      class="dashboard-body"
    >
      <div class="patients-table-card">
        <div class="table-wrap">
          <PatientsDataTable
            fill
            :patients="visiblePatients"
            :loading="loadingPatients || loadingActivityPatients || !!togglingPatientId"
            :service-options="serviceFilterOptions"
            :service-filter="search.trim() ? '' : serviceFilter"
            :service-filter-disabled="Boolean(search.trim())"
            @update:service-filter="serviceFilter = $event"
            :show-receptionist="canFilterByReceptionist || historyMode"
            :show-toggle-active="false"
            show-print
            show-admin-delete
            :printing-patient-id="printingPatientId"
            @print="printPatientReceipt"
            @edit="openEditModal"
            @reconsult="openReconsultModal"
            @delete="deletePatient"
          />
        </div>
      </div>
    </section>

    <UiFormModal
      v-if="showModal && activeReceptionTab === 'enregistrement'"
      title-id="modal-title"
      title="Nouveau patient"
      subtitle="Enregistrement et consultation"
      :icon="UserPlus"
      @close="closeModal"
    >
      <form
        id="reception-new-patient-form"
        class="ui-form-modal__form reception-modal-form"
        @submit.prevent="createPatientAndVisit"
      >
        <ReceptionPatientIdentityFields
          v-model:full-name="form.fullName"
          v-model:age="form.age"
          v-model:age-unit="form.ageUnit"
          v-model:phone="form.phone"
          v-model:gender="form.gender"
        />

        <div class="form-grid-2">
          <UiSelect
            v-model="form.service"
            label="Service"
            required
          >
            <option value="" disabled>
              {{ services.length ? uiText('Sélectionner un service') : uiText('Aucun service disponible') }}
            </option>
            <option
              v-if="form.service && !services.some((s) => s.name === form.service)"
              :value="form.service"
            >
              {{ clinicServiceText(form.service) }}
            </option>
            <option v-for="service in services" :key="service.id" :value="service.name">
              {{ clinicServiceText(service.name) }}
            </option>
          </UiSelect>
          <UiSelect v-model="form.doctorId" label="Médecin" required>
            <option value="" disabled>{{
              formServiceDoctors.length ? uiText('Sélectionner') : uiText('Aucun médecin sur ce service')
            }}</option>
            <option v-for="doctor in formServiceDoctors" :key="doctor.id" :value="doctor.id">
              Dr {{ fullName(doctor.firstName, doctor.lastName) }}
            </option>
          </UiSelect>
        </div>

        <UiAlert v-if="!formServiceDoctors.length" type="warning" message="Aucun médecin lié à ce service. Affectez les médecins au service depuis la page Services." />
        <p v-if="!formServiceDoctors.length" class="doctors-empty-alert__links">
          <RouterLink to="/admin/services">{{ uiText('Services') }}</RouterLink>
          <span aria-hidden="true"> · </span>
          <RouterLink to="/admin/employes">{{ uiText('Employés') }}</RouterLink>
        </p>

        <div v-if="formIsKine && !formBillingExempt" class="form-grid-2">
          <UiInput
            v-model="form.sessionsCount"
            label="Nombre de séances"
            type="number"
            min="1"
            step="1"
            required
          />
          <UiInput money
            v-model="form.sessionPrice"
            label="Prix par séance (FCFA)"
            type="number"
            min="0"
            placeholder="5000"
            :icon="Banknote"
            required
          />
        </div>
        <p v-if="formIsKine && formKineShare" class="doctor-hint doctor-hint--compact">
          {{
            translateTemplate('{sessions} séance(s) × {price} — part médecin {quota} : {share}', {
              sessions: formSessionsCount,
              price: formatFcfa(formSessionPrice),
              quota: formKineShare.quotaLabel,
              share: formatFcfa(formKineShare.doctorShareFcfa),
            })
          }}
        </p>

        <div v-if="!formIsKine" class="form-grid-2">
          <UiInput money
            v-if="!formBillingExempt && doctorNeedsConsultationAmountInput(formDoctor)"
            v-model="form.consultationAmount"
            label="Montant consultation (FCFA)"
            type="number"
            min="0"
            placeholder="5000"
            :icon="Banknote"
            required
          />
          <div
            v-else-if="!formBillingExempt && doctorShowsFixedConsultationPrice(formDoctor)"
            class="total-preview total-preview--compact"
          >
            <span>{{ uiText('Prix consultation') }}</span>
            <strong>{{ formatFcfa(formEffectiveAmount) }}</strong>
          </div>
        </div>

        <p v-if="!formIsKine && formDoctorQuotaHint" class="doctor-hint doctor-hint--compact">{{ formDoctorQuotaHint }}</p>
        <p v-else-if="!formIsKine && doctorIsFixedSalary(formDoctor)" class="doctor-hint doctor-hint--compact">
          {{ uiText('Médecin salarié — saisissez le montant de la consultation.') }}
        </p>

        <ReceptionReductionFields
          v-if="showFormConsultationBilling"
          v-model:reduction-fcfa="form.reduction"
          v-model:reduction-percent="formReductionPercent"
          :amount-fcfa="formEffectiveAmount"
        >
          <div class="total-preview total-preview--compact">
            <span>{{ uiText(formIsKine ? 'Montant à encaisser' : 'Total à payer') }}</span>
            <strong>{{ formatFcfa(formTotal) }}</strong>
          </div>
        </ReceptionReductionFields>
      </form>

      <template #footer>
        <UiButton type="button" variant="ghost" @click="closeModal">Annuler</UiButton>
        <UiButton type="button" variant="ghost" :icon="RotateCcw" @click="resetForm">Effacer</UiButton>
        <UiButton
          type="submit"
          form="reception-new-patient-form"
          variant="primary"
          :icon="Printer"
          :loading="submitting"
        >
          Valider
        </UiButton>
      </template>
    </UiFormModal>

    <UiFormModal
      v-if="showEditModal && selectedPatient"
      :title="isReceptionist ? 'Modifier les informations du patient' : 'Modifier le patient'"
      :subtitle="selectedPatient.code"
      :icon="Pencil"
      @close="closeEditModal"
    >
      <div v-if="loadingEdit" class="reception-modal-loading">Chargement…</div>

      <form
        v-else
        id="reception-edit-patient-form"
        class="ui-form-modal__form reception-modal-form"
        novalidate
        @submit.prevent="saveEdit"
      >
        <template v-if="isReceptionist">
          <div class="form-grid-2">
            <UiInput
              v-model="editForm.fullName"
              label="Nom et prénom"
              placeholder="Ex. Fatimé Abakar"
              required
            />
            <UiInput
              v-model="editForm.phone"
              label="Téléphone"
              placeholder="06 XX XX XX XX"
            />
            <UiInput
              v-model="editForm.age"
              label="Âge"
              type="number"
              min="0"
              :max="editAgeMax"
              required
            />
            <UiSelect v-model="editForm.ageUnit" label="Unité d'âge" required>
              <option v-for="unit in editAgeUnitOptions" :key="unit.value" :value="unit.value">
                {{ unit.label }}
              </option>
            </UiSelect>
            <UiSelect v-model="editForm.service" label="Service" required>
              <option value="" disabled>
                {{ services.length ? uiText('Sélectionner un service') : uiText('Aucun service disponible') }}
              </option>
              <option
                v-if="editForm.service && !services.some((s) => s.name === editForm.service)"
                :value="editForm.service"
              >
                {{ clinicServiceText(editForm.service) }}
              </option>
              <option v-for="service in services" :key="service.id" :value="service.name">
                {{ clinicServiceText(service.name) }}
              </option>
            </UiSelect>
            <UiSelect v-model="editForm.doctorId" label="Médecin">
              <option value="">{{ uiText('Sélectionner') }}</option>
              <option
                v-if="editForm.doctorId && !editServiceDoctors.some((doctor) => doctor.id === editForm.doctorId)"
                :value="editForm.doctorId"
              >
                Dr {{ editDoctor ? fullName(editDoctor.firstName, editDoctor.lastName) : uiText('Médecin du dossier') }}
              </option>
              <option v-for="doctor in editServiceDoctors" :key="doctor.id" :value="doctor.id">
                Dr {{ fullName(doctor.firstName, doctor.lastName) }}
              </option>
            </UiSelect>
          </div>
        </template>
        <template v-else>
          <ReceptionPatientIdentityFields
            v-model:full-name="editForm.fullName"
            v-model:age="editForm.age"
            v-model:age-unit="editForm.ageUnit"
            v-model:phone="editForm.phone"
            v-model:gender="editForm.gender"
          />

          <div class="form-grid-2">
            <UiSelect v-model="editForm.service" label="Service">
              <option value="" disabled>
                {{ services.length ? uiText('Sélectionner un service') : uiText('Aucun service disponible') }}
              </option>
              <option
                v-if="editForm.service && !services.some((s) => s.name === editForm.service)"
                :value="editForm.service"
              >
                {{ clinicServiceText(editForm.service) }}
              </option>
              <option v-for="service in services" :key="service.id" :value="service.name">
                {{ clinicServiceText(service.name) }}
              </option>
            </UiSelect>
            <UiSelect v-model="editForm.doctorId" label="Médecin">
              <option value="">{{
                editServiceDoctors.length ? uiText('Sélectionner') : uiText('Aucun médecin sur ce service')
              }}</option>
              <option
                v-if="editForm.doctorId && !editServiceDoctors.some((doctor) => doctor.id === editForm.doctorId)"
                :value="editForm.doctorId"
              >
                Dr {{ editDoctor ? fullName(editDoctor.firstName, editDoctor.lastName) : uiText('Médecin du dossier') }}
              </option>
              <option v-for="doctor in editServiceDoctors" :key="doctor.id" :value="doctor.id">
                Dr {{ fullName(doctor.firstName, doctor.lastName) }}
              </option>
            </UiSelect>
          </div>

          <UiSelect v-model="editForm.treatingDoctorId" label="Médecin traitant (dossier)">
            <option value="">{{ uiText('Aucun (optionnel)') }}</option>
            <option v-for="doctor in editServiceDoctors" :key="doctor.id" :value="doctor.id">
              Dr {{ fullName(doctor.firstName, doctor.lastName) }}
            </option>
          </UiSelect>

          <p v-if="selectedPatient.treatingDoctor" class="doctor-hint doctor-hint--compact">
            {{ uiText('Médecin traitant actuel :') }}
            Dr {{ fullName(selectedPatient.treatingDoctor.firstName, selectedPatient.treatingDoctor.lastName) }}
          </p>

          <UiAlert v-if="!editServiceDoctors.length" type="warning" message="Aucun médecin lié à ce service. Affectez les médecins au service depuis la page Services." />
          <p v-if="!editServiceDoctors.length" class="doctors-empty-alert__links">
            <RouterLink to="/admin/services">{{ uiText('Services') }}</RouterLink>
            <span aria-hidden="true"> · </span>
            <RouterLink to="/admin/employes">{{ uiText('Employés') }}</RouterLink>
          </p>

          <div v-if="showEditConsultationFields" class="form-grid-2">
            <UiInput money
              v-model="editForm.consultationAmount"
              :label="selectedPatient.waitingVisit?.billingKind === 'exam' ? 'Montant (FCFA)' : 'Montant consultation (FCFA)'"
              type="number"
              min="0"
              placeholder="5000"
              :icon="Banknote"
            />
          </div>

          <p v-if="editDoctorQuotaHint" class="doctor-hint doctor-hint--compact">{{ editDoctorQuotaHint }}</p>
          <p v-else-if="doctorIsFixedSalary(editDoctor)" class="doctor-hint doctor-hint--compact">
            {{ uiText('Médecin salarié — saisissez le montant de la consultation.') }}
          </p>

          <ReceptionReductionFields
            v-if="showEditConsultationFields"
            v-model:reduction-fcfa="editForm.reduction"
            v-model:reduction-percent="editReductionPercent"
            :amount-fcfa="editEffectiveAmount"
          >
            <div class="total-preview total-preview--compact">
              <span>{{ uiText('Total à payer') }}</span>
              <strong>{{ formatFcfa(editTotal) }}</strong>
            </div>
          </ReceptionReductionFields>
        </template>
      </form>

      <template #footer>
        <UiButton type="button" variant="ghost" @click="closeEditModal">Annuler</UiButton>
        <UiButton
          v-if="!loadingEdit && selectedPatient"
          type="button"
          variant="ghost"
          :icon="Printer"
          :loading="printingPatientId === selectedPatient.id"
          :disabled="!!printingPatientId"
          @click="printPatientReceipt(selectedPatient)"
        >
          Réimprimer le reçu
        </UiButton>
        <UiButton
          v-if="!loadingEdit"
          type="button"
          variant="ghost"
          :icon="RotateCcw"
          @click="resetEditForm"
        >
          Effacer
        </UiButton>
        <UiButton
          type="submit"
          form="reception-edit-patient-form"
          variant="primary"
          :icon="Pencil"
          :loading="savingEdit"
          :disabled="loadingEdit"
        >
          Enregistrer
        </UiButton>
      </template>
    </UiFormModal>

    <UiFormModal
      v-if="showReconsultModal && selectedPatient"
      title="Reconsultation"
      :subtitle="`${fullName(selectedPatient.firstName, selectedPatient.lastName)} — ${selectedPatient.code}`"
      :icon="RotateCcw"
      @close="closeReconsultModal"
    >
      <form
        id="reception-reconsult-form"
        class="ui-form-modal__form reception-modal-form"
        @submit.prevent="submitReconsultation"
      >
        <p class="reconsult-hint">
          {{
            uiText(
              'Nouvelle visite de consultation — examens, opérations et hospitalisation peuvent être prescrits à chaque passage. Si la validité du médecin est encore active, la consultation est gratuite (0 FCFA). L\'historique précédent reste enregistré dans le dossier patient.',
            )
          }}
        </p>

        <ReceptionPatientIdentityFields
          v-model:full-name="reconsultForm.fullName"
          v-model:age="reconsultForm.age"
          v-model:age-unit="reconsultForm.ageUnit"
          v-model:phone="reconsultForm.phone"
          v-model:gender="reconsultForm.gender"
        />

        <div class="form-grid-2">
          <UiSelect
            v-model="reconsultForm.service"
            label="Service"
            required
          >
            <option value="" disabled>
              {{ services.length ? uiText('Sélectionner un service') : uiText('Aucun service disponible') }}
            </option>
            <option
              v-if="reconsultForm.service && !services.some((s) => s.name === reconsultForm.service)"
              :value="reconsultForm.service"
            >
              {{ clinicServiceText(reconsultForm.service) }}
            </option>
            <option v-for="service in services" :key="service.id" :value="service.name">
              {{ clinicServiceText(service.name) }}
            </option>
          </UiSelect>
          <UiSelect v-model="reconsultForm.doctorId" label="Médecin" required>
            <option value="" disabled>{{
              reconsultServiceDoctors.length ? uiText('Sélectionner') : uiText('Aucun médecin sur ce service')
            }}</option>
            <option v-for="doctor in reconsultServiceDoctors" :key="doctor.id" :value="doctor.id">
              Dr {{ fullName(doctor.firstName, doctor.lastName) }}
            </option>
          </UiSelect>
        </div>

        <UiAlert v-if="!reconsultServiceDoctors.length" type="warning" message="Aucun médecin lié à ce service. Affectez les médecins au service depuis la page Services." />

        <div v-if="reconsultIsKine && !reconsultBillingExempt" class="form-grid-2">
          <UiInput
            v-model="reconsultForm.sessionsCount"
            label="Nombre de séances"
            type="number"
            min="1"
            step="1"
            required
          />
          <UiInput money
            v-model="reconsultForm.sessionPrice"
            label="Prix par séance (FCFA)"
            type="number"
            min="0"
            placeholder="5000"
            :icon="Banknote"
            required
          />
        </div>

        <div v-if="!reconsultIsKine" class="form-grid-2">
          <UiInput money
            v-if="!reconsultBillingExempt && doctorNeedsConsultationAmountInput(reconsultDoctor)"
            v-model="reconsultForm.consultationAmount"
            label="Montant consultation (FCFA)"
            type="number"
            min="0"
            placeholder="5000"
            :icon="Banknote"
            required
          />
          <div
            v-else-if="!reconsultBillingExempt && doctorShowsFixedConsultationPrice(reconsultDoctor)"
            class="total-preview total-preview--compact"
          >
            <span>{{ uiText('Prix consultation') }}</span>
            <strong>{{ formatFcfa(reconsultEffectiveAmount) }}</strong>
          </div>
        </div>

        <p v-if="!reconsultIsKine && reconsultDoctorQuotaHint" class="doctor-hint doctor-hint--compact">{{ reconsultDoctorQuotaHint }}</p>
        <p v-else-if="!reconsultIsKine && doctorIsFixedSalary(reconsultDoctor)" class="doctor-hint doctor-hint--compact">
          {{ uiText('Médecin salarié — saisissez le montant de la consultation.') }}
        </p>

        <ReceptionReductionFields
          v-if="showReconsultConsultationBilling"
          v-model:reduction-fcfa="reconsultForm.reduction"
          v-model:reduction-percent="reconsultReductionPercent"
          :amount-fcfa="reconsultEffectiveAmount"
        >
          <div class="total-preview total-preview--compact">
            <span>{{ uiText(reconsultIsKine ? 'Montant à encaisser' : 'Total à payer') }}</span>
            <strong>{{ formatFcfa(reconsultTotal) }}</strong>
          </div>
        </ReceptionReductionFields>

        <p v-if="renewalPreview" class="renewal-banner" :class="{ 'renewal-banner--free': renewalPreview.withinValidity }">
          {{ renewalPreview.message }}
        </p>
        <p v-else-if="loadingRenewalPreview" class="doctor-hint">{{ uiText('Calcul du tarif…') }}</p>
      </form>

      <template #footer>
        <UiButton type="button" variant="ghost" @click="closeReconsultModal">Annuler</UiButton>
        <UiButton
          type="submit"
          form="reception-reconsult-form"
          variant="primary"
          :loading="submittingReconsult"
        >
          {{ submittingReconsult ? 'Envoi…' : 'Valider' }}
        </UiButton>
      </template>
    </UiFormModal>
  </div>
</template>

<style scoped>
.reception-dashboard {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-height: 0;
  overflow: visible;
}

.dashboard-sticky {
  flex: 0 0 auto;
  overflow: visible;
  position: relative;
  z-index: 30;
  margin: calc(-1 * var(--page-padding-y)) calc(-1 * var(--page-padding-x)) 0;
  padding: 0.65rem var(--page-padding-x) 0.5rem;
  background: var(--bg-app);
  border-bottom: none;
  box-shadow: none;
}

.dashboard-sticky :deep(.page-header) {
  margin-bottom: 0.625rem;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.65rem 1rem;
}

.dashboard-sticky :deep(.page-header__actions) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.45rem;
  margin-inline-start: auto;
}

.reception-page-tabs {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin: 0 0 0.65rem;
  padding: 0.2rem;
  background: #f1f5f9;
  border: 1px solid var(--border);
  border-radius: 10px;
  width: fit-content;
  max-width: 100%;
}

.reception-page-tabs__btn {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.35rem 0.65rem;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  font-family: var(--font);
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.reception-page-tabs__btn--active {
  background: #fff;
  color: var(--primary-700, #1d4ed8);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.dashboard-sticky :deep(.page-header__main) {
  gap: 0.625rem;
}

.dashboard-sticky :deep(.page-header__icon) {
  width: 2.25rem;
  height: 2.25rem;
  border-radius: 10px;
  box-shadow: none;
}

.dashboard-sticky :deep(.page-header__icon svg) {
  width: 18px;
  height: 18px;
}

.dashboard-sticky :deep(.page-header h1) {
  font-size: 1.125rem;
  line-height: 1.2;
}

.dashboard-sticky :deep(.page-header p) {
  margin-top: 0.1rem;
  font-size: 0.75rem;
  line-height: 1.3;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 10.75rem), 1fr));
  gap: 0.4rem;
  margin: 0;
}

@media (min-width: 1200px) {
  .stats-grid {
    grid-template-columns: none;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
  }
}

.stats-grid--loading {
  opacity: 0.65;
  pointer-events: none;
}

.dash-stat {
  display: flex;
  align-items: flex-start;
  gap: 0.35rem;
  padding: 0.35rem 0.45rem;
  min-width: 0;
  border-radius: var(--radius-sm);
  overflow: hidden;
}

button.dash-stat {
  width: 100%;
  margin: 0;
  font: inherit;
  color: inherit;
  text-align: start;
  cursor: pointer;
}

.dash-stat--link:focus-visible {
  outline: 2px solid var(--primary-600);
  outline-offset: 2px;
}

.dash-stat--active {
  box-shadow:
    var(--shadow-md),
    0 0 0 2px var(--primary-600);
}

#patients-registered-list {
  scroll-margin-top: 1rem;
}

.dash-stat__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 1.45rem;
  height: 1.45rem;
  border-radius: 8px;
  flex-shrink: 0;
}

.dash-stat--teal .dash-stat__icon {
  background: var(--primary-100);
  color: var(--primary-700);
}

.dash-stat--amber .dash-stat__icon {
  background: var(--warning-bg);
  color: var(--warning);
}

.dash-stat--blue .dash-stat__icon {
  background: var(--medical-blue-light);
  color: var(--medical-blue);
}

.dash-stat--violet .dash-stat__icon {
  background: #ede9fe;
  color: #7c3aed;
}

.dash-stat--rose .dash-stat__icon {
  background: #ffe4e6;
  color: #e11d48;
}

.dash-stat--green .dash-stat__icon {
  background: #dcfce7;
  color: #15803d;
}

.dash-stat__body {
  min-width: 0;
  flex: 1;
}

.dash-stat__label {
  display: block;
  font-size: 0.625rem;
  font-weight: 600;
  color: var(--text-muted);
  line-height: 1.15;
}

.dash-stat__value {
  display: flex;
  align-items: baseline;
  gap: 0.15rem;
  margin-top: 0.05rem;
  font-size: 1rem;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.1;
  color: var(--text);
  white-space: nowrap;
}

.dash-stat__unit {
  font-size: 0.625rem;
  font-weight: 600;
  color: var(--text-muted);
}

.dash-stat__hint {
  display: block;
  margin-top: 0.15rem;
  font-size: 0.625rem;
  color: var(--text-light);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dashboard-body {
  flex: none;
  display: flex;
  flex-direction: column;
  padding-top: 0;
  overflow: visible;
}

.patients-panel-sticky {
  margin-top: 0.4rem;
  padding-top: 0.4rem;
  padding-bottom: 0.2rem;
  border-top: 1px solid var(--border);
}

.patients-table-card {
  flex: none;
  display: flex;
  flex-direction: column;
  margin-top: 0.25rem;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-sm);
}

.patients-table-card .table-wrap {
  display: flex;
  flex-direction: column;
  padding: 0.5rem 0.75rem 0.75rem;
}

.patients-table-card .table-wrap :deep(.simple-table-shell) {
  height: auto;
  max-height: none;
  overflow: visible;
}

.patients-table-card .table-wrap :deep(.simple-table-scroll) {
  flex: none;
  overflow-x: auto;
  overflow-y: visible;
}

.page-alert {
  margin-top: 0 !important;
  margin-bottom: 0.5rem;
  padding: 0.5rem 0.75rem !important;
  font-size: 0.8125rem !important;
}

.table-toolbar {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  margin-bottom: 0;
}

.table-toolbar__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}

.table-toolbar__title {
  min-width: 0;
  flex: 1;
}

.table-toolbar__title h3 {
  margin: 0;
  font-size: 0.9375rem;
  font-weight: 700;
  color: var(--text);
  line-height: 1.2;
}

.table-toolbar__title p {
  margin: 0.1rem 0 0;
  font-size: 0.6875rem;
  color: var(--text-muted);
  line-height: 1.3;
}

.table-toolbar__actions {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
  flex-shrink: 0;
  margin-inline-start: auto;
}

.table-toolbar__new {
  flex-shrink: 0;
  white-space: nowrap;
  align-self: center;
}

.table-toolbar__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.55rem 0.65rem;
  min-width: 0;
}

.receptionist-filter {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  flex-shrink: 0;
}

.receptionist-filter__select {
  height: 2.25rem;
  min-width: 11rem;
  max-width: 16rem;
  padding: 0 0.55rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-card);
  color: var(--text);
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
}

.date-range-filter {
  display: flex;
  flex-wrap: nowrap;
  align-items: flex-end;
  gap: 0.35rem;
  flex-shrink: 0;
}

.date-filter {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  flex-shrink: 0;
}

.date-filter__label {
  font-size: 0.625rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.date-filter__input {
  height: 2.25rem;
  width: 8.75rem;
  max-width: 100%;
  padding: 0 0.5rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-card);
  color: var(--text);
  font: inherit;
  font-size: 0.8125rem;
}

.date-filter__today {
  margin-bottom: 0.35rem;
  padding: 0;
  border: none;
  background: none;
  color: var(--primary-600, #0d9488);
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  text-align: start;
  white-space: nowrap;
}

.date-filter__today:hover {
  text-decoration: underline;
}

.date-filter__clear {
  color: #b45309;
}

.table-toolbar__search {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.2rem;
  flex: 0 1 15rem;
  min-width: 9rem;
  max-width: 15rem;
  padding: 0;
}

.search-compact {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  width: 100%;
  min-width: 0;
  padding: 0.4rem 0.75rem;
  border: 1.5px solid var(--border);
  border-radius: 999px;
  background: #fff;
  transition: border-color 0.2s, box-shadow 0.2s;
}

.search-compact:focus-within {
  border-color: var(--primary-500);
  box-shadow: 0 0 0 3px var(--focus-ring-sm);
}

.search-compact__icon {
  color: var(--text-light);
  flex-shrink: 0;
}

.search-compact__input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  font-size: 0.8125rem;
  color: var(--text);
  outline: none;
}

.search-compact__input::placeholder {
  color: var(--text-light);
}

.search-compact__clear {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  height: 1.25rem;
  border: 0;
  border-radius: 999px;
  background: #f1f5f9;
  color: var(--text-muted);
  cursor: pointer;
}

.search-compact__clear:hover {
  background: #e2e8f0;
}

.search-count {
  font-size: 0.6875rem;
  color: var(--text-muted);
  line-height: 1;
  padding-left: 0.25rem;
}

.row-actions {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 0.25rem;
}

.row-actions :deep(.ui-btn--sm) {
  padding: 0.35rem 0.55rem;
  font-size: 0.75rem;
  gap: 0.3rem;
}

.reconsult-hint,
.doctor-hint {
  margin: 0 0 0.75rem;
  font-size: 0.8125rem;
  color: var(--text-muted);
  line-height: 1.45;
}

.doctor-hint {
  margin-top: 0.5rem;
}

.reconsult-hint {
  margin: 0;
  font-size: 0.875rem;
  line-height: 1.5;
}

.renewal-banner {
  margin: 0.75rem 0 0;
  padding: 0.65rem 0.85rem;
  border-radius: var(--radius-sm);
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--warning);
  background: var(--warning-bg);
  border: 1px solid color-mix(in srgb, var(--warning) 25%, transparent);
}

.renewal-banner--free {
  color: var(--success);
  background: var(--success-bg);
  border-color: color-mix(in srgb, var(--success) 25%, transparent);
}

.form-section {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 1rem;
  background: var(--primary-50);
  border: 1px solid var(--primary-100);
  border-radius: var(--radius-sm);
}

.form-section__title {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.75rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--primary-800);
}

.form-section :deep(.ui-field) {
  margin-bottom: 0;
}

.form-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}

.form-grid-2--single {
  grid-template-columns: 1fr;
}

@media (max-width: 560px) {
  .form-grid-2 {
    grid-template-columns: 1fr;
  }
}

.total-preview {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 0.35rem;
  padding: 0.65rem 0.9rem;
  background: #fff;
  border: 1.5px solid var(--primary-200);
  border-radius: var(--radius-sm);
}

.total-preview span {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.total-preview strong {
  font-size: 1.125rem;
  color: var(--primary-800);
}

.gender-field {
  margin: 0;
  padding: 0;
  border: 0;
}

.gender-field legend {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--text);
  margin-bottom: 0.45rem;
  padding: 0;
}

.gender-options {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.5rem;
}

.gender-option {
  padding: 0.7rem 0.75rem;
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
  background: #fff;
  color: var(--text-muted);
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s;
}

.gender-option--active {
  border-color: var(--primary-500);
  background: var(--primary-50);
  color: var(--primary-800);
}

.reception-modal-form {
  gap: 0.65rem;
}

.reception-modal-form :deep(.ui-field) {
  margin-bottom: 0;
}

.reception-modal-form .form-grid-2 {
  gap: 0.6rem;
}

.reception-modal-loading {
  padding: 2rem 0;
  text-align: center;
  color: var(--text-light);
  font-size: 0.875rem;
}

.doctor-hint--compact {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.35;
}

.doctors-empty-alert__links {
  margin: -0.25rem 0 0;
  font-size: 0.8125rem;
}

.doctors-empty-alert__links a {
  color: var(--primary-700, #4b5d2a);
  font-weight: 600;
}

.total-preview--compact {
  padding: 0.5rem 0.75rem;
  gap: 0.2rem;
}

.total-preview--compact span {
  font-size: 0.6875rem;
}

.total-preview--compact strong {
  font-size: 1rem;
}

@media (max-width: 1100px) {
  .table-toolbar__title h3 {
    font-size: 0.8125rem;
  }

  .table-toolbar__title p {
    font-size: 0.625rem;
  }

  .table-toolbar__filters {
    gap: 0.4rem 0.5rem;
  }

  .date-filter__input {
    height: 2rem;
    width: 7.25rem;
    padding: 0 0.35rem;
    font-size: 0.75rem;
  }

  .date-filter__today {
    font-size: 0.625rem;
    margin-bottom: 0.25rem;
  }

  .receptionist-filter__select {
    height: 2rem;
    min-width: 9.5rem;
    font-size: 0.75rem;
  }

  .search-compact {
    padding: 0.3rem 0.55rem;
    gap: 0.3rem;
  }

  .search-compact__input {
    font-size: 0.75rem;
  }

  .search-count {
    display: none;
  }

  .table-toolbar__new {
    min-height: 2rem;
    padding-inline: 0.7rem;
    font-size: 0.75rem;
  }
}

@media (max-width: 1199px) {
  .reception-dashboard {
    height: auto;
    overflow: visible;
  }

  .dash-stat__hint {
    white-space: normal;
  }

  .dashboard-sticky {
    margin: calc(-1 * var(--page-padding-y)) calc(-1 * var(--page-padding-x)) 0;
    padding: 0.5rem var(--page-padding-x) 0.55rem;
  }

  .stats-grid {
    gap: 0.3rem;
  }

  .dash-stat__value {
    font-size: 0.9rem;
  }

  .dashboard-body {
    flex: none;
    min-height: auto;
  }

  .patients-table-card {
    flex: none;
    min-height: auto;
  }

  .table-wrap {
    max-height: 55dvh;
  }

  .col-actions {
    width: auto;
  }

  .table-toolbar__top {
    flex-wrap: wrap;
  }

  .table-toolbar__search {
    flex: 1 1 100%;
    max-width: none;
    min-width: 0;
  }

  .date-filter__input {
    width: 6.75rem;
  }

  .row-actions {
    flex-wrap: wrap;
  }

  .modal__footer :deep(.ui-btn) {
    flex: 1;
  }
}

@media (max-width: 520px) {
  .table-toolbar__top {
    flex-direction: column;
    align-items: stretch;
  }

  .table-toolbar__new {
    width: 100%;
  }

  .table-toolbar__filters {
    flex-wrap: wrap;
  }

  .table-toolbar__actions {
    width: 100%;
    margin-inline-start: 0;
  }

  .receptionist-filter,
  .receptionist-filter__select {
    width: 100%;
    max-width: none;
  }

  .search-compact {
    width: 100%;
  }

  .date-filter__input {
    width: auto;
    min-width: 0;
    flex: 1;
  }

  .date-range-filter {
    flex-wrap: wrap;
    width: 100%;
  }
}
</style>
