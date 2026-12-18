import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildReceptionPatientListParams,
  canonicalReceptionServiceName,
  receptionRadioActivityAmountFcfa,
} from './reception-patient-list.ts'

describe('recherche dans la liste des patients réception', () => {
  it('fusionne les libellés de service imagerie et radiologie', () => {
    assert.equal(canonicalReceptionServiceName('Imagerie'), 'Imagerie')
    assert.equal(canonicalReceptionServiceName('Radiologie'), 'Imagerie')
    assert.equal(canonicalReceptionServiceName('Radiologie médicale'), 'Imagerie')
  })

  it('calcule le montant radio à 10 000 FCFA par patient', () => {
    assert.equal(receptionRadioActivityAmountFcfa(7), 70_000)
    assert.equal(receptionRadioActivityAmountFcfa(-1), 0)
  })

  it('cherche dans tout l’historique sans conserver les filtres de période ou de service', () => {
    assert.deepEqual(
      buildReceptionPatientListParams({
        search: '  PAT-4180 ',
        historyMode: false,
        from: '2026-12-04',
        to: '2026-12-04',
        createdById: 'rec-1',
        doctorId: 'doc-1',
        service: 'Radiologie',
      }),
      { q: 'PAT-4180' },
    )
  })

  it('garde le comportement des filtres quand la recherche est vide', () => {
    assert.deepEqual(
      buildReceptionPatientListParams({
        search: '  ',
        historyMode: false,
        from: '2026-12-03',
        to: '2026-12-04',
        createdById: 'rec-1',
        doctorId: 'doc-1',
        service: 'Radiologie',
      }),
      {
        from: '2026-12-03',
        to: '2026-12-04',
        createdById: 'rec-1',
        doctorId: 'doc-1',
        service: 'Radiologie',
      },
    )
  })
})
