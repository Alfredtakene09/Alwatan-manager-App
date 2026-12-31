<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Wallet, Banknote, Save } from '@lucide/vue'
import '@/assets/gestionnaire-page.css'
import '@/assets/gestionnaire-form-modal.css'
import UiFormModal from '@/components/ui/UiFormModal.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiAlert from '@/components/ui/UiAlert.vue'
import { formatFcfa } from '@/lib/roles'
import { useAppI18n } from '@/i18n/useAppI18n'

const props = defineProps<{
  open: boolean
  cashierName: string
  businessDate: string
  expectedCashFcfa: number
  /** Montant réel déjà saisi, repris dans le champ pour le corriger. */
  currentCashFcfa?: number | null
  saving?: boolean
}>()

const emit = defineEmits<{
  close: []
  confirm: [physicalCashFcfa: number]
}>()

const { uiText } = useAppI18n()
const amount = ref('')

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) amount.value = props.currentCashFcfa == null ? '' : String(props.currentCashFcfa)
  },
)

/** Null tant que rien de valide n'est saisi : 0 doit être tapé, jamais supposé. */
const counted = computed(() => {
  const raw = String(amount.value ?? '').trim()
  const value = Number(raw)
  return raw !== '' && Number.isInteger(value) && value >= 0 ? value : null
})
const gap = computed(() =>
  counted.value == null ? null : counted.value - props.expectedCashFcfa,
)

function submit() {
  if (counted.value != null && !props.saving) emit('confirm', counted.value)
}
</script>

<template>
  <UiFormModal
    v-if="open"
    title-id="gestionnaire-disburse-modal"
    title="Modifier le versement"
    :subtitle="`${cashierName} — ${businessDate}`"
    :icon="Wallet"
    @close="emit('close')"
  >
    <UiInput
      v-model="amount"
      money
      label="Somme réellement encaissée (FCFA)"
      type="number"
      required
      min="0"
      :icon="Banknote"
      @keydown.enter.prevent="submit"
    />
    <div class="gestionnaire-preview-box">
      <div class="gestionnaire-preview-box__row">
        <span>{{ uiText('Somme attendue') }}</span>
        <strong>{{ formatFcfa(expectedCashFcfa) }}</strong>
      </div>
      <div v-if="gap != null" class="gestionnaire-preview-box__row gestionnaire-preview-box__row--amount">
        <span>{{ uiText('Écart') }}</span>
        <strong>{{ gap > 0 ? '+' : '' }}{{ formatFcfa(gap) }}</strong>
      </div>
    </div>
    <UiAlert type="info" :message="uiText('Ce montant remplace la somme attendue dans le solde. Vous pourrez encore le corriger.')" />

    <template #footer>
      <UiButton variant="ghost" @click="emit('close')">Annuler</UiButton>
      <UiButton variant="primary" :icon="Save" :disabled="counted == null" :loading="saving" @click="submit">
        {{ uiText('Enregistrer le montant réel') }}
      </UiButton>
    </template>
  </UiFormModal>
</template>
