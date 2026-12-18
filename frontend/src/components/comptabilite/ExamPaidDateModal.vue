<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CalendarClock } from '@lucide/vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiFormModal from '@/components/ui/UiFormModal.vue'
import { useAppI18n } from '@/i18n/useAppI18n'
import { toLocalDateKey } from '@/lib/date-filters'
import { EXAM_KIND_LABELS, LAB_BILLABLE_EXAM_KINDS, type ExamKindSlug } from '@/lib/exam-catalog/types'
import type { LabExamPendingItem } from '@/lib/lab-exam-pending'

const props = withDefaults(
  defineProps<{
    item: LabExamPendingItem | null
    saving?: boolean
  }>(),
  { saving: false },
)

const emit = defineEmits<{
  close: []
  save: [id: string, kind: ExamKindSlug, date: string]
}>()
const open = defineModel<boolean>('open', { default: false })
const { uiText } = useAppI18n()
const selectedKind = ref<ExamKindSlug | ''>('')
const dateValue = ref('')

const availableKinds = computed(() =>
  LAB_BILLABLE_EXAM_KINDS.filter((kind) => {
    const invoice = props.item?.invoicesByKind?.[kind]
    return (invoice?.paidFcfa ?? invoice?.netFcfa ?? 0) > 0 ||
      props.item?.paidKinds?.includes(kind) === true
  }),
)

function dateForKind(kind: ExamKindSlug | '') {
  if (!kind || !props.item) return ''
  const raw = props.item.paidAtByKind?.[kind] ?? props.item.paidAt ?? props.item.updatedAt
  const date = new Date(raw)
  return Number.isNaN(date.getTime()) ? '' : toLocalDateKey(date)
}

watch(
  [open, () => props.item],
  ([isOpen]) => {
    if (!isOpen) return
    selectedKind.value = availableKinds.value[0] ?? ''
    dateValue.value = dateForKind(selectedKind.value)
  },
  { immediate: true },
)

watch(selectedKind, (kind) => {
  dateValue.value = dateForKind(kind)
})

function close() {
  open.value = false
  emit('close')
}

function submit() {
  if (!props.item || !selectedKind.value || !dateValue.value || props.saving) return
  emit('save', props.item.id, selectedKind.value, dateValue.value)
}
</script>

<template>
  <UiFormModal
    :open="open"
    title="Modifier la date"
    :subtitle="item ? `${item.visit.patient.code} — ${item.visit.patient.firstName} ${item.visit.patient.lastName}` : undefined"
    :icon="CalendarClock"
    @close="close"
  >
    <form v-if="item" class="paid-date-form" @submit.prevent="submit">
      <label class="paid-date-form__field">
        <span>{{ uiText("Type d'examen") }}</span>
        <select v-model="selectedKind" required :disabled="saving || availableKinds.length < 2">
          <option v-for="kind in availableKinds" :key="kind" :value="kind">
            {{ uiText(EXAM_KIND_LABELS[kind]) }}
          </option>
        </select>
      </label>
      <label class="paid-date-form__field">
        <span>{{ uiText('Date du paiement') }}</span>
        <input v-model="dateValue" type="date" required :disabled="saving" />
      </label>
    </form>

    <template #footer>
      <UiButton variant="ghost" :disabled="saving" @click="close">{{ uiText('Annuler') }}</UiButton>
      <UiButton
        variant="primary"
        :disabled="saving || !selectedKind || !dateValue"
        @click="submit"
      >
        {{ saving ? uiText('Traitement en cours…') : uiText('Enregistrer') }}
      </UiButton>
    </template>
  </UiFormModal>
</template>

<style scoped>
.paid-date-form {
  display: grid;
  gap: 1rem;
}

.paid-date-form__field {
  display: grid;
  gap: 0.35rem;
  color: var(--text, #0f172a);
  font-size: 0.8125rem;
  font-weight: 600;
}

.paid-date-form__field input,
.paid-date-form__field select {
  min-height: 2.5rem;
  padding: 0.4rem 0.6rem;
  border: 1px solid var(--border, #cbd5e1);
  border-radius: var(--radius-sm, 0.375rem);
  background: var(--bg-card, #fff);
  color: inherit;
  font: inherit;
}
</style>
