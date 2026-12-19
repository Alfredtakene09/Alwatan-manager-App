import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { summarizeAdminExpenseFlows } from './admin-expense-flow-summary.js'

describe('synthèse des dépenses administratives', () => {
  it('sépare les factures pharmacie des sorties normales après les filtres', () => {
    const summary = summarizeAdminExpenseFlows([
      { id: '1', amountFcfa: 1200, flow: 'SORTIE', status: 'VALIDATED', purchase: { invoiceNumber: 'F1', lines: [] } },
      { id: '2', amountFcfa: 800, flow: 'SORTIE', status: 'PENDING', purchase: null },
      { id: '3', amountFcfa: 400, flow: 'ENTREE', status: 'VALIDATED' },
      { id: '4', amountFcfa: 9000, flow: 'SORTIE', status: 'REJECTED', purchase: { invoiceNumber: 'F2', lines: [] } },
    ])

    assert.deepEqual(summary, {
      entreeFcfa: 400,
      entreeCount: 1,
      sortieFcfa: 2000,
      sortieCount: 2,
      pharmacyInvoiceFcfa: 1200,
      pharmacyInvoiceCount: 1,
      normalSortieFcfa: 800,
      normalSortieCount: 1,
    })
    assert.equal(summary.pharmacyInvoiceFcfa + summary.normalSortieFcfa, summary.sortieFcfa)
  })
})
