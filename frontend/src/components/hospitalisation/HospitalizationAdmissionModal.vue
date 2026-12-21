<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { BedDouble, Printer, Save } from '@lucide/vue'
import api from '@/api/client'
import UiFormModal from '@/components/ui/UiFormModal.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiBadge from '@/components/ui/UiBadge.vue'
import ClinicLetterhead from '@/components/ClinicLetterhead.vue'
import ReceptionReductionFields from '@/components/reception/ReceptionReductionFields.vue'
import { matchReceptionReductionPercent } from '@/lib/reception-reduction'
import { formatFcfa, fullName } from '@/lib/roles'
import {
  admissionFormFromHospitalization,
  computeHospitalizationBilling,
  defaultAdmissionForm,
  endDateFromStayDays,
  printHospitalizationAdmission,
  stayDaysFromDates,
  type HospitalizationAdmissionForm,
} from '@/lib/hospitalization-admission'
import { parsePrescribedHospitalisationDays } from '@/lib/lab-notes'
import { useAppI18n } from '@/i18n/useAppI18n'
import { useAuthStore } from '@/stores/auth'
import { translateTemplate } from '@/lib/dashboard-i18n'

export type AdmissionAvailableBed = {
  id: string
  code: string
  label: string | null
  roomId: string
  roomName: string
  dailyRateFcfa: number
}

export type AdmissionAvailableRoom = {
  id: string
  name: string
  dailyRateFcfa: number
  autoBedId: string | null
  availableBeds: AdmissionAvailableBed[]
}

export type AdmissionRoomTypeOption = {
  type: 'VIP' | 'SIMPLE'
  label: string
  roomName: string
  dailyRateFcfa: number
  availableCount: number
  autoRoomId: string | null
  autoBedId?: string | null
  availableBeds?: AdmissionAvailableBed[]
  availableRooms?: AdmissionAvailableRoom[]
  blockedReason?: 'VIP_OCCUPIED' | null
}

export type AdmissionHospContext = {
  id: string
  status: string
  roomType: string
  dailyRateFcfa: number
  reductionFcfa?: number
  startDate?: string | null
  endDate?: string | null
  service?: string | null
  attendingDoctor?: string | null
  attendingDoctorId?: string | null
  bedId?: string | null
  doctorInstructions?: string | null
  visit: {
    patient: {
      code: string
      firstName: string
      lastName: string
    }
    consultation?: {
      doctor?: { id?: string; firstName: string; lastName: string } | null
      doctorComment?: string | null
      diagnosis?: string | null
      clinicalNotes?: string | null
    } | null
    assignedDoctor?: { id?: string; firstName: string; lastName: string } | null
  }
  room?: { id?: string; name: string; type?: string } | null
  attendingDoctorUser?: { id: string; firstName: string; lastName: string } | null
}

type RoomTypeChoice = '' | 'VIP' | 'SIMPLE'
type DoctorOption = { id: string; firstName: string; lastName: string }

const props = withDefaults(
  defineProps<{
    hosp: AdmissionHospContext | null
    roomTypes: AdmissionRoomTypeOption[]
    mode?: 'create' | 'edit' | 'view'
    submitting?: boolean
  }>(),
  { mode: 'create' },
)

const emit = defineEmits<{
  close: []
  confirm: [payload: HospitalizationAdmissionForm & { hospitalizationId: string; roomId?: string; bedId?: string }]
}>()

const { uiText, localeCode, isArabic } = useAppI18n()
const auth = useAuthStore()

const roomTypeChoice = ref<RoomTypeChoice>('')
const roomChoice = ref('')
const bedChoice = ref('')
const doctors = ref<DoctorOption[]>([])
const form = ref<HospitalizationAdmissionForm>(defaultAdmissionForm({
  patientFirstName: '',
  patientLastName: '',
}))

const isReadonly = computed(() => props.mode === 'view')
const isEditStay = computed(() => props.mode === 'edit')
const isProgrammed = computed(() => props.mode === 'edit' || props.mode === 'view')
const isVipForm = computed(() => form.value.roomType === 'VIP')

const serviceLabel = computed(() => 'Hospitalisation')

const selectedRoomType = computed(() =>
  props.roomTypes.find((room) => room.type === roomTypeChoice.value) ?? null,
)

const availableRooms = computed(() => selectedRoomType.value?.availableRooms ?? [])

const selectedRoom = computed(
  () => availableRooms.value.find((room) => room.id === roomChoice.value) ?? null,
)

const availableBeds = computed(() => {
  if (selectedRoom.value) return selectedRoom.value.availableBeds
  return selectedRoomType.value?.availableBeds ?? []
})

const billing = computed(() =>
  computeHospitalizationBilling(
    form.value.startDate,
    form.value.stayDays,
    form.value.dailyRateFcfa,
    Number(form.value.reductionFcfa) || 0,
  ),
)

const reductionPercent = ref('')
const reductionFcfaText = computed({
  get: () => String(form.value.reductionFcfa ?? 0),
  set: (value: string) => {
    const parsed = Number.parseInt(String(value).replace(/\s/g, ''), 10)
    form.value.reductionFcfa = Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  },
})

function syncReductionPercent() {
  const match = matchReceptionReductionPercent(billing.value.grossFcfa, Number(form.value.reductionFcfa) || 0)
  reductionPercent.value = match != null ? String(match) : ''
}

const datesValid = computed(() => {
  if (isEditStay.value) {
    return Boolean(form.value.startDate && form.value.endDate && form.value.stayDays >= 1)
  }
  return form.value.stayDays >= 1 && Boolean(form.value.startDate)
})

const canSubmit = computed(() => {
  if (!props.hosp || !datesValid.value || isReadonly.value) return false
  if (props.mode === 'edit') return true
  if (!roomTypeChoice.value || !selectedRoomType.value?.autoRoomId) return false
  if (availableRooms.value.length > 0 && !roomChoice.value) return false
  if (availableBeds.value.length > 0 && !bedChoice.value) return false
  return true
})

const modalTitle = computed(() => {
  void localeCode.value
  if (props.mode === 'edit') return uiText('Modifier le séjour')
  return uiText("Profil d'admission hospitalière")
})

const modalSubtitle = computed(() => {
  void localeCode.value
  if (props.mode === 'view') return "Consultation du profil d'admission"
  if (props.mode === 'edit') {
    return [form.value.patientName, form.value.patientCode].filter(Boolean).join(' — ')
  }
  return "Formulaire d'admission hospitalière"
})

const footerLabels = computed(() => {
  void localeCode.value
  return {
    close: uiText(isReadonly.value ? 'Fermer' : 'Annuler'),
    printPaid: uiText('Réimprimer le reçu'),
    printFree: uiText('Réimprimer le reçu'),
    saving: uiText('Enregistrement…'),
    save: uiText('Enregistrer'),
    validate: uiText('Enregistrer'),
  }
})

function prefDoctorId() {
  if (!props.hosp) return ''
  return (
    props.hosp.attendingDoctorId ||
    props.hosp.attendingDoctorUser?.id ||
    props.hosp.visit.consultation?.doctor?.id ||
    props.hosp.visit.assignedDoctor?.id ||
    ''
  )
}

async function loadDoctors() {
  try {
    const { data } = await api.get<DoctorOption[]>('/visits/doctors')
    doctors.value = Array.isArray(data) ? data : []
  } catch {
    doctors.value = []
  }
}

function syncStayEndDate() {
  if (!form.value.startDate || form.value.stayDays < 1) return
  form.value.endDate = endDateFromStayDays(form.value.startDate, form.value.stayDays)
}

function applySelectedDoctorLabel() {
  const doctor = doctors.value.find((d) => d.id === form.value.attendingDoctorId)
  if (doctor) {
    form.value.attendingDoctor = `Dr ${fullName(doctor.firstName, doctor.lastName)}`
  }
}

function syncFormFromContext() {
  if (!props.hosp) return
  if (isProgrammed.value) {
    form.value = admissionFormFromHospitalization(props.hosp)
    roomTypeChoice.value = (props.hosp.roomType as RoomTypeChoice) || ''
    roomChoice.value = props.hosp.room?.id ?? ''
    bedChoice.value = props.hosp.bedId ?? ''
  } else {
    roomTypeChoice.value = ''
    roomChoice.value = ''
    bedChoice.value = ''
    const prescribedDays = parsePrescribedHospitalisationDays(props.hosp.visit.consultation?.clinicalNotes)
    const baseForm = admissionFormFromHospitalization(props.hosp)
    form.value = defaultAdmissionForm({
      patientFirstName: props.hosp.visit.patient.firstName,
      patientLastName: props.hosp.visit.patient.lastName,
      patientCode: props.hosp.visit.patient.code,
      attendingDoctor: baseForm.attendingDoctor,
      attendingDoctorId: prefDoctorId() || baseForm.attendingDoctorId,
      doctorInstructions: baseForm.doctorInstructions,
      roomType: props.hosp.roomType,
      dailyRateFcfa: props.hosp.dailyRateFcfa,
      prescribedStayDays: prescribedDays,
      stayDays: prescribedDays ?? 1,
    })
  }
  form.value.service = serviceLabel.value
  if (!form.value.attendingDoctorId) {
    form.value.attendingDoctorId = prefDoctorId()
  }
  applySelectedDoctorLabel()
  syncReductionPercent()
}

watch(
  () => [props.hosp, props.mode] as const,
  () => syncFormFromContext(),
  { immediate: true },
)

watch(roomTypeChoice, () => {
  if (isProgrammed.value) return
  const roomType = selectedRoomType.value
  form.value.roomType = roomTypeChoice.value
  const firstRoom = availableRooms.value[0] ?? null
  roomChoice.value = firstRoom?.id ?? roomType?.autoRoomId ?? ''
  applySelectedRoomToForm()
})

watch(roomChoice, () => {
  if (isProgrammed.value) return
  applySelectedRoomToForm()
})

watch(bedChoice, () => {
  if (isProgrammed.value) return
  applySelectedBedToForm()
})

function applySelectedRoomToForm() {
  const roomType = selectedRoomType.value
  const room = selectedRoom.value
  form.value.roomName = room?.name ?? roomType?.roomName ?? ''
  form.value.dailyRateFcfa = room?.dailyRateFcfa ?? roomType?.dailyRateFcfa ?? 0
  bedChoice.value = room?.autoBedId ?? availableBeds.value[0]?.id ?? ''
  applySelectedBedToForm()
}

function applySelectedBedToForm() {
  form.value.bedId = bedChoice.value
  const selectedBed = availableBeds.value.find((b) => b.id === bedChoice.value)
  if (selectedBed) {
    form.value.roomName = selectedBed.roomName
    form.value.dailyRateFcfa = selectedBed.dailyRateFcfa
  }
}

watch(
  () => form.value.attendingDoctorId,
  () => applySelectedDoctorLabel(),
)

watch(
  () => [form.value.startDate, form.value.stayDays] as const,
  () => {
    if (isReadonly.value || isEditStay.value) return
    syncStayEndDate()
  },
)

function onStayDaysInput(value: string | number) {
  const parsed = Number.parseInt(String(value), 10)
  form.value.stayDays = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1
  syncStayEndDate()
}

function onEndDateInput(value: string | number) {
  const next = String(value)
  form.value.endDate = next
  if (form.value.startDate && next) {
    form.value.stayDays = stayDaysFromDates(form.value.startDate, next)
  }
}

function onPrint() {
  syncStayEndDate()
  applySelectedDoctorLabel()
  const user = auth.user
  printHospitalizationAdmission(
    {
      ...form.value,
      collectedBy: user ? fullName(user.firstName, user.lastName) : form.value.collectedBy,
    },
    { autoPrint: true },
  )
}

function onSubmit() {
  if (!props.hosp || !canSubmit.value) return
  syncStayEndDate()
  applySelectedDoctorLabel()
  const selectedBed = availableBeds.value.find((b) => b.id === bedChoice.value)
  const payload: HospitalizationAdmissionForm & {
    hospitalizationId: string
    roomId?: string
    bedId?: string
  } = {
    ...form.value,
    reductionFcfa: billing.value.reductionFcfa,
    hospitalizationId: props.hosp.id,
    attendingDoctorId: form.value.attendingDoctorId || '',
    bedId: form.value.bedId || bedChoice.value || selectedBed?.id || '',
  }
  if (props.mode === 'create') {
    const roomId = selectedBed?.roomId ?? selectedRoom.value?.id ?? selectedRoomType.value?.autoRoomId
    if (!roomId) return
    emit('confirm', { ...payload, roomId, bedId: selectedBed?.id ?? payload.bedId })
    return
  }
  emit('confirm', payload)
}

onMounted(loadDoctors)
</script>

<template>
  <UiFormModal
    v-if="hosp"
    :size="isEditStay ? 'default' : 'large'"
    :title="modalTitle"
    :subtitle="modalSubtitle"
    :icon="BedDouble"
    @close="emit('close')"
  >
    <div v-if="isEditStay" class="hosp-edit-stay">
      <p class="hosp-edit-stay__meta">
        <strong>{{ form.patientName }}</strong>
        <span v-if="form.patientCode">{{ form.patientCode }}</span>
        <span v-if="form.roomName">{{ form.roomName }}</span>
      </p>
      <UiInput v-model="form.startDate" label="Date d'entrée" type="date" readonly />
      <UiInput
        :model-value="form.endDate"
        label="Date de sortie"
        type="date"
        required
        @update:model-value="onEndDateInput"
      />
      <p v-if="datesValid" class="hosp-edit-stay__hint">
        {{ uiText('Durée du séjour : {n} jour(s)').replace('{n}', String(form.stayDays)) }}
        <template v-if="form.dailyRateFcfa > 0">
          — {{ formatFcfa(billing.netFcfa) }}
        </template>
      </p>
      <ReceptionReductionFields
        v-if="form.dailyRateFcfa > 0"
        v-model:reduction-fcfa="reductionFcfaText"
        v-model:reduction-percent="reductionPercent"
        :amount-fcfa="billing.grossFcfa"
        allow-all-roles
      />
      <p v-if="billing.reductionFcfa > 0" class="hosp-edit-stay__hint">
        {{ formatFcfa(billing.grossFcfa) }} − {{ formatFcfa(billing.reductionFcfa) }} =
        <strong>{{ formatFcfa(billing.netFcfa) }}</strong>
      </p>
    </div>

    <div v-else class="hosp-adm-form" :class="{ 'hosp-adm-form--vip': isVipForm }">
      <ClinicLetterhead doc-title="Profil d'admission hospitalière" />

      <div class="hosp-adm-form__doc-title">
        <h2>{{ uiText("Profil d'admission hospitalière") }}</h2>
        <p v-if="!isArabic" dir="rtl">{{ isVipForm ? 'ملف دخول عنبر VIP' : 'ملف دخول عنبر' }}</p>
        <div v-if="isVipForm" class="hosp-adm-form__vip-banner" aria-hidden="true">VIP</div>
      </div>

      <section class="hosp-adm-form__section hosp-adm-form__section--patient">
        <h3>{{ uiText('Patient') }}</h3>
        <div class="hosp-adm-form__patient-card">
          <div class="hosp-adm-form__patient-name">{{ form.patientName }}</div>
          <div class="hosp-adm-form__patient-meta">
            <span>{{ uiText('Matricule') }} : <strong>{{ form.patientCode }}</strong></span>
          </div>
        </div>
      </section>

      <section class="hosp-adm-form__section hosp-adm-form__section--highlight">
        <h3>{{ uiText('Chambre') }}</h3>
        <template v-if="isProgrammed">
          <div class="hosp-adm-form__room-summary">
            <UiBadge :variant="form.roomType === 'VIP' ? 'primary' : 'info'">
              {{ form.roomType === 'VIP' ? 'VIP' : uiText('Simple') }}
            </UiBadge>
            <span v-if="form.roomName">{{ form.roomName }}</span>
            <strong>{{ formatFcfa(form.dailyRateFcfa) }}/{{ uiText('nuit') }}</strong>
          </div>
        </template>
        <template v-else>
          <UiSelect v-model="roomTypeChoice" label="Type de chambre" required>
            <option value="">{{ uiText('Sélectionner VIP ou Simple') }}</option>
            <option
              v-for="room in roomTypes"
              :key="room.type"
              :value="room.type"
            :disabled="!(room.availableRooms?.length || room.availableCount)"
            >
              {{ uiText(room.label) }}
              {{
                room.availableCount
                  ? `— ${formatFcfa(room.dailyRateFcfa)}/${uiText('nuit')}`
                  : `— ${uiText('indisponible')}`
              }}
            </option>
          </UiSelect>
          <p v-if="roomTypeChoice && selectedRoomType && !selectedRoomType.availableCount && !availableRooms.length" class="hosp-adm-form__hint hosp-adm-form__hint--warn">
            <template v-if="selectedRoomType.blockedReason === 'VIP_OCCUPIED'">
              {{ uiText('Aucune chambre VIP libre pour le moment.') }}
            </template>
            <template v-else>
              {{
                translateTemplate('Aucune place libre en chambre {type} pour le moment.', {
                  type: uiText(selectedRoomType.label),
                })
              }}
            </template>
          </p>
          <UiSelect
            v-if="roomTypeChoice && availableRooms.length && !isReadonly"
            v-model="roomChoice"
            label="Salle"
            required
          >
            <option value="" disabled>{{ uiText('Sélectionner une salle') }}</option>
            <option v-for="room in availableRooms" :key="room.id" :value="room.id">
              {{ room.name }} — {{ formatFcfa(room.dailyRateFcfa) }}/{{ uiText('nuit') }}
            </option>
          </UiSelect>
          <div v-if="selectedRoom" class="hosp-adm-form__room-summary">
            <UiBadge :variant="selectedRoomType?.type === 'VIP' ? 'primary' : 'info'">
              {{ uiText(selectedRoomType?.label ?? '') }}
            </UiBadge>
            <span>{{ selectedRoom.name }}</span>
            <strong>{{ formatFcfa(selectedRoom.dailyRateFcfa) }}/{{ uiText('nuit') }}</strong>
          </div>
          <UiSelect
            v-if="roomChoice && availableBeds.length && !isReadonly"
            v-model="bedChoice"
            label="Lit"
            required
          >
            <option value="" disabled>{{ uiText('Sélectionner un lit') }}</option>
            <option v-for="bed in availableBeds" :key="bed.id" :value="bed.id">
              {{ bed.label || bed.code }}
            </option>
          </UiSelect>
        </template>
      </section>

      <section class="hosp-adm-form__section">
        <h3>{{ uiText('Dates du séjour') }}</h3>
        <div class="hosp-adm-form__grid">
          <UiInput v-model="form.startDate" label="Date d'entrée" type="date" :readonly="isReadonly" required />
          <UiInput
            :model-value="form.stayDays"
            label="Nombre de jours"
            type="number"
            min="1"
            max="365"
            :readonly="isReadonly"
            required
            @update:model-value="onStayDaysInput"
          />
        </div>
        <p v-if="form.startDate && form.stayDays >= 1" class="hosp-adm-form__hint">
          {{ uiText('Durée du séjour : {n} jour(s)').replace('{n}', String(form.stayDays)) }}
        </p>
      </section>

      <section class="hosp-adm-form__section">
        <h3>{{ uiText('Service et médecin') }}</h3>
        <div class="hosp-adm-form__grid">
          <div class="hosp-adm-form__readonly-item">
            <span class="hosp-adm-form__readonly-label">{{ uiText('Service') }}</span>
            <strong class="hosp-adm-form__readonly-value">{{ uiText(serviceLabel) }}</strong>
          </div>
          <UiSelect
            v-if="!isReadonly"
            v-model="form.attendingDoctorId"
            label="Médecin hospitalier"
          >
            <option value="">{{ uiText('Sélectionner un médecin') }}</option>
            <option v-for="doctor in doctors" :key="doctor.id" :value="doctor.id">
              Dr {{ fullName(doctor.firstName, doctor.lastName) }}
            </option>
          </UiSelect>
          <div v-else class="hosp-adm-form__readonly-item">
            <span class="hosp-adm-form__readonly-label">{{ uiText('Médecin hospitalier') }}</span>
            <strong class="hosp-adm-form__readonly-value">{{ form.attendingDoctor || '—' }}</strong>
          </div>
        </div>
        <p v-if="!isReadonly" class="hosp-adm-form__hint">
          {{ uiText('Prérempli depuis le médecin de la visite — modifiable pour cette hospitalisation.') }}
        </p>
      </section>

      <section class="hosp-adm-form__section">
        <h3>{{ uiText('Réduction') }}</h3>
        <UiInput money
          v-if="isReadonly"
          :model-value="form.reductionFcfa"
          label="Réduction (FCFA)"
          type="number"
          readonly
        />
        <ReceptionReductionFields
          v-else
          v-model:reduction-fcfa="reductionFcfaText"
          v-model:reduction-percent="reductionPercent"
          :amount-fcfa="billing.grossFcfa"
          allow-all-roles
        />
      </section>

      <section class="hosp-adm-form__section hosp-adm-form__section--instructions">
        <h3>{{ uiText('Instructions du médecin traitant') }}</h3>
        <label class="hosp-adm-form__textarea-label" for="doctor-instructions">
          {{ uiText('Diagnostic, consignes et observations') }}
        </label>
        <textarea
          id="doctor-instructions"
          v-model="form.doctorInstructions"
          class="hosp-adm-form__textarea"
          rows="10"
          :readonly="isReadonly"
          :placeholder="uiText('Instructions médicales pour le séjour hospitalier…')"
        />
      </section>

      <section v-if="datesValid && form.dailyRateFcfa > 0" class="hosp-adm-form__total-bar">
        <div class="hosp-adm-form__total-details">
          <span>{{ billing.nights }} {{ uiText('nuitée(s)') }} × {{ formatFcfa(form.dailyRateFcfa) }}</span>
          <span v-if="billing.reductionFcfa > 0">{{ uiText('Réduction') }} : − {{ formatFcfa(billing.reductionFcfa) }}</span>
        </div>
        <div class="hosp-adm-form__total-amount">
          <span>{{ uiText('Montant total') }}</span>
          <strong>{{ formatFcfa(billing.netFcfa) }}</strong>
        </div>
      </section>
    </div>

    <template #footer>
      <UiButton variant="ghost" @click="emit('close')">{{ footerLabels.close }}</UiButton>
      <UiButton
        v-if="!isEditStay"
        variant="secondary"
        :icon="Printer"
        :disabled="!datesValid"
        @click="onPrint"
      >
        {{ billing.netFcfa > 0 ? footerLabels.printPaid : footerLabels.printFree }}
      </UiButton>
      <UiButton
        v-if="!isReadonly"
        variant="primary"
        :icon="Save"
        :disabled="!canSubmit || submitting"
        @click="onSubmit"
      >
        {{ submitting ? footerLabels.saving : mode === 'edit' ? footerLabels.save : footerLabels.validate }}
      </UiButton>
    </template>
  </UiFormModal>
</template>

<style scoped>
.hosp-edit-stay {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.hosp-edit-stay__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.75rem;
  margin: 0 0 0.85rem;
  font-size: 0.875rem;
  color: var(--text-muted);
}

.hosp-edit-stay__meta strong {
  color: var(--text);
}

.hosp-edit-stay__hint {
  margin: 0.15rem 0 0;
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--text-muted);
}

.hosp-adm-form {
  position: relative;
}

.hosp-adm-form--vip .hosp-adm-form__doc-title {
  border-color: #b91c1c;
  background: linear-gradient(180deg, #fff8f8 0%, #ffffff 100%);
}

.hosp-adm-form__doc-title {
  text-align: center;
  margin: 0 0 1.25rem;
  padding: 1rem 1.1rem;
  border: 2px solid var(--primary-200);
  border-radius: var(--radius-sm);
  background: linear-gradient(180deg, var(--primary-50) 0%, #ffffff 100%);
}

.hosp-adm-form__doc-title h2 {
  margin: 0;
  font-size: 1rem;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #991b1b;
}

.hosp-adm-form__doc-title p {
  margin: 0.35rem 0 0;
  font-size: 0.875rem;
  font-weight: 700;
  color: #b91c1c;
}

.hosp-adm-form__vip-banner {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 0.65rem;
  padding: 0.3rem 1rem;
  border: 2px solid #b91c1c;
  border-radius: 6px;
  color: #b91c1c;
  font-weight: 800;
  font-size: 0.875rem;
  letter-spacing: 0.14em;
  background: #fff;
}

.hosp-adm-form__section {
  margin-bottom: 1.25rem;
  padding-bottom: 1rem;
  border-bottom: 1px solid var(--border);
}

.hosp-adm-form__section--patient {
  padding: 0;
  border-bottom: none;
}

.hosp-adm-form__section--highlight {
  padding: 1rem;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: linear-gradient(180deg, #fafcf7 0%, #ffffff 100%);
}

.hosp-adm-form__section--instructions {
  padding: 1rem;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: #fafcfd;
}

.hosp-adm-form__section--instructions h3 {
  text-align: center;
  margin-bottom: 0.5rem;
}

.hosp-adm-form__section--instructions .hosp-adm-form__textarea {
  min-height: 240px;
}

.hosp-adm-form__section h3 {
  margin: 0 0 0.75rem;
  font-size: 0.8125rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #b91c1c;
}

.hosp-adm-form__patient-card {
  padding: 1rem 1.1rem;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: linear-gradient(135deg, #f8faf5 0%, #ffffff 100%);
}

.hosp-adm-form__patient-name {
  font-size: 1.125rem;
  font-weight: 700;
  color: var(--text);
}

.hosp-adm-form__patient-meta {
  margin-top: 0.35rem;
  font-size: 0.8125rem;
  color: var(--text-muted);
}

.hosp-adm-form__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}

.hosp-adm-form__readonly-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}

.hosp-adm-form__readonly-item {
  padding: 0.75rem 0.85rem;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: #f8fafc;
}

.hosp-adm-form__readonly-label {
  display: block;
  margin-bottom: 0.25rem;
  font-size: 0.6875rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.hosp-adm-form__readonly-value {
  display: block;
  font-size: 0.9375rem;
  font-weight: 700;
  color: var(--text);
  line-height: 1.35;
}

.hosp-adm-form__hint {
  margin: 0.65rem 0 0;
  font-size: 0.8125rem;
  color: var(--text-muted);
}

.hosp-adm-form__hint--warn {
  color: #b45309;
  font-weight: 600;
}

.hosp-adm-form__room-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  margin-top: 0.85rem;
  padding: 0.65rem 0.75rem;
  border-radius: var(--radius-sm);
  background: #f8fafc;
  border: 1px solid var(--border);
  font-size: 0.8125rem;
}

.hosp-adm-form__room-summary strong {
  margin-left: auto;
  color: var(--text);
}

.hosp-adm-form__total-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  margin-top: 0.25rem;
  padding: 1rem 1.1rem;
  border-radius: var(--radius-sm);
  background: linear-gradient(135deg, #ecfdf5 0%, #f0fdf4 100%);
  border: 2px solid #86efac;
}

.hosp-adm-form__total-details {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.8125rem;
  color: #166534;
}

.hosp-adm-form__total-amount {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.15rem;
  text-align: right;
}

.hosp-adm-form__total-amount span {
  font-size: 0.75rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #15803d;
}

.hosp-adm-form__total-amount strong {
  font-size: 1.35rem;
  font-weight: 800;
  color: #14532d;
  line-height: 1.1;
}

.hosp-adm-form__textarea-label {
  display: block;
  margin-bottom: 0.35rem;
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--text-muted);
}

.hosp-adm-form__textarea {
  width: 100%;
  min-height: 120px;
  padding: 0.75rem;
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
  font-family: inherit;
  font-size: 0.875rem;
  line-height: 1.55;
  resize: vertical;
  background:
    repeating-linear-gradient(
      transparent,
      transparent 27px,
      #e2e8f0 27px,
      #e2e8f0 28px
    );
  background-color: #fafcfd;
}

.hosp-adm-form__textarea:focus {
  outline: none;
  border-color: var(--border-focus);
  box-shadow: 0 0 0 3px rgba(107, 124, 62, 0.15);
}

@media (max-width: 768px) {
  .hosp-adm-form__grid,
  .hosp-adm-form__readonly-grid {
    grid-template-columns: 1fr;
  }

  .hosp-adm-form__room-summary strong {
    margin-left: 0;
    width: 100%;
  }

  .hosp-adm-form__total-bar {
    flex-direction: column;
    align-items: stretch;
  }

  .hosp-adm-form__total-amount {
    align-items: flex-start;
    text-align: left;
  }
}
</style>
