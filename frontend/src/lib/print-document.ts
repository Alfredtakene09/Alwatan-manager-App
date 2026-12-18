import { CLINIC, clinicTaxLine } from './clinic'
import { formatFcfa, formatFcfaCompact, formatFcfaDual, formatFcfaShort } from './format-fcfa'
import {
  EXTERNAL_TICKET_THANKS_KEY,
  PENDING_PAYMENT_STATUS_FR,
  resolveExternalTicketPaidLabel,
  shouldPrintPendingPaymentThanks,
} from './external-ticket-copy'
import { getAppLocale, translateUi, translateUiLocale } from '@/i18n/translate'
import { loadCatalog } from '@/i18n/catalogs'
import { formatReceiptDateFr, formatReceiptTimeFr } from '@/i18n/locale-format'
import {
  extractBasePanelLabel,
  normalizeLabLabelKey,
  primaryPrescribedSectionOrExamName,
} from '@/lib/lab-prescribed-panels'

// Tickets / impressions bilingues FR + AR : l’arabe doit être chargé quelle que soit la langue UI.
await loadCatalog('ar').catch(() => {})

const formatFcfaPrint = formatFcfa
const t = translateUi

/**
 * Libellés ticket thermique FR + AR (indépendant de la langue UI).
 * Lignes : FR à gauche · valeur au centre · AR à droite.
 */
export function thermalAr(text: string | null | undefined): string {
  if (text == null) return ''
  const fr = text.trim()
  if (!fr) return ''
  const ar = translateUiLocale(fr, 'ar').trim()
  return ar && ar !== fr ? ar : ''
}

export function thermalBi(text: string | null | undefined): string {
  if (text == null) return ''
  const fr = text.trim()
  if (!fr) return ''
  const ar = thermalAr(fr)
  if (!ar) return fr
  return `${ar} / ${fr}`
}

export function thermalBiTemplate(templateFr: string, params: Record<string, string | number>): string {
  let fr = templateFr
  for (const [key, value] of Object.entries(params)) {
    fr = fr.replaceAll(`{${key}}`, String(value))
  }
  return fr
}

export function thermalArTemplate(templateFr: string, params: Record<string, string | number>): string {
  let ar = translateUiLocale(templateFr, 'ar')
  for (const [key, value] of Object.entries(params)) {
    ar = ar.replaceAll(`{${key}}`, String(value))
  }
  return ar && ar !== templateFr ? ar : ''
}

export const CLINIC_PRINT_STYLES = `
  * { box-sizing: border-box; }
  /* margin 0 : évite l’en-tête/pied navigateur (date, about:blank, 1/1) */
  @page { margin: 0; }
  @page print-a5 {
    size: A5 portrait;
    margin: 0;
  }
  @page print-a4 {
    size: A4 portrait;
    margin: 0;
  }
  @page print-a4-report {
    size: A4 portrait;
    margin: 12mm 10mm 16mm 10mm;
    @bottom-center {
      content: "Page " counter(page);
      font-size: 9px;
      color: #64748b;
      font-family: 'Segoe UI', Arial, sans-serif;
    }
  }
  body {
    font-family: 'Segoe UI', Arial, Helvetica, sans-serif;
    padding: 28px 32px;
    color: #1a1a1a;
    max-width: 720px;
    margin: 0 auto;
    background: #fff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  body.print-a5 {
    page: print-a5;
    max-width: none;
    width: 100%;
    padding: 8mm 10mm;
  }
  body.print-a4 {
    page: print-a4;
    max-width: none;
    width: 100%;
    padding: 12mm 14mm;
    margin: 0;
  }
  body.print-a4-report {
    page: print-a4-report;
    max-width: none;
    width: 100%;
    padding: 0 2mm 6mm;
    margin: 0;
  }
  body.print-a4-report table {
    page-break-inside: auto;
  }
  body.print-a4-report thead {
    display: table-header-group;
  }
  /* Pas table-footer-group : le pied se répéterait à chaque page. */
  body.print-a4-report tfoot {
    display: table-row-group;
  }
  body.print-a4-report tr {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  body.print-a4-report .clinic-header {
    break-after: avoid;
    page-break-after: avoid;
  }
  body.print-a4-report .report-totals {
    margin-top: 10px;
    width: 100%;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  body.print-a4-report .report-section-title {
    font-size: 13px;
    font-weight: 700;
    color: #134e4a;
    margin: 14px 0 6px;
    break-after: avoid;
    page-break-after: avoid;
  }
  body.print-a4-report .report-own-page {
    break-after: page;
    page-break-after: always;
  }
  body.print-a4-report .report-own-page:last-child {
    break-after: auto;
    page-break-after: auto;
  }
  body.print-a4-report .report-totals th,
  body.print-a4-report .report-totals td,
  body.print-a4-report tfoot th,
  body.print-a4-report tfoot td {
    font-weight: 700;
    background: #f1f5f9;
  }
  .print-invoice-page {
    page-break-after: always;
    break-after: page;
  }
  .print-invoice-page:last-child {
    page-break-after: auto;
    break-after: auto;
  }
  .clinic-header {
    position: relative;
    display: block;
    border-bottom: 2px dashed #ccc;
    padding: 0 88px 14px;
    margin-bottom: 16px;
    min-height: 80px;
    text-align: center;
  }
  .clinic-logo {
    position: absolute;
    left: 0;
    top: 0;
    width: 76px;
    height: 76px;
    object-fit: contain;
  }
  .clinic-logo--right {
    left: auto;
    right: 0;
  }
  .clinic-header--dual-logo {
    padding-left: 88px;
    padding-right: 88px;
  }
  .clinic-info {
    text-align: center;
  }
  .clinic-info h1 {
    margin: 0 0 4px;
    font-size: 18px;
    line-height: 1.3;
  }
  .clinic-ar {
    margin: 0 0 6px;
    font-size: 14px;
    color: #334155;
    font-family: 'Noto Naskh Arabic', 'Amiri', 'Tahoma', 'Arial', sans-serif;
  }
  .clinic-contact {
    margin: 0 0 2px;
    font-size: 12px;
    color: #475569;
    line-height: 1.45;
  }
  .doc-title {
    margin: 10px 0 0;
    font-size: 13px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #0f766e;
    text-align: center;
  }
  .row {
    display: flex;
    justify-content: space-between;
    margin: 8px 0;
    font-size: 13px;
    gap: 12px;
  }
  .row strong { font-weight: 700; text-align: right; }
  .total {
    border-top: 2px solid #111;
    margin-top: 12px;
    padding-top: 12px;
    font-size: 16px;
    font-weight: 700;
  }
  .footer {
    text-align: center;
    margin-top: 20px;
    font-size: 10px;
    color: #666;
    line-height: 1.5;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    margin: 10px 0;
  }
  th, td {
    border: 1px solid #e2e8f0;
    padding: 6px 8px;
    text-align: left;
  }
  th { background: #f8fafc; font-size: 11px; }
  .notes {
    margin: 10px 0 0;
    font-size: 12px;
    color: #475569;
    white-space: pre-wrap;
  }

  /* Reçu consultation — modèle PDF */
  .receipt-invoice {
    width: 100%;
  }
  .receipt-invoice__head {
    margin-bottom: 0;
  }
  .receipt-invoice__head-top {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 88px;
    margin-bottom: 10px;
    padding: 0 96px;
  }
  .receipt-invoice__logo {
    position: absolute;
    left: 0;
    top: 50%;
    transform: translateY(-50%);
    width: 88px;
    height: 88px;
    object-fit: contain;
  }
  .receipt-invoice__titles {
    text-align: center;
    width: 100%;
  }
  .receipt-invoice__clinic-name {
    margin: 0;
    font-size: 16px;
    font-weight: 800;
    color: #3e6640;
    line-height: 1.25;
    letter-spacing: 0.01em;
    text-align: center;
    white-space: nowrap;
  }
  .receipt-invoice__clinic-ar {
    margin: 0 0 6px;
    font-size: 15px;
    font-weight: 600;
    color: #c62828;
    text-align: center;
    font-family: 'Noto Naskh Arabic', 'Amiri', 'Tahoma', 'Arial', sans-serif;
  }
  .receipt-invoice__brand {
    width: 100%;
  }
  .receipt-invoice__contact-box {
    background: #f3f3f3;
    border: 1px solid #d4d4d4;
    padding: 10px 12px;
  }
  .receipt-invoice__contact {
    margin: 0 0 3px;
    font-size: 12px;
    color: #222;
    line-height: 1.45;
  }
  .receipt-invoice__contact:last-child {
    margin-bottom: 0;
  }
  .receipt-invoice__dash {
    border: 0;
    border-top: 2px dashed #888;
    margin: 16px 0;
  }
  .receipt-invoice__meta {
    margin: 0 0 4px;
  }
  .receipt-invoice__meta-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    column-gap: 18px;
    row-gap: 4px;
  }
  .receipt-invoice__field {
    margin: 0;
    font-size: 12px;
    line-height: 1.4;
    color: #111;
  }
  .receipt-invoice__label {
    color: #3e6640;
    font-weight: 700;
  }
  .receipt-invoice__inline {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin: 8px 0 0;
    padding: 6px 0;
    border-top: 1px solid #bdbdbd;
    border-bottom: 1px solid #bdbdbd;
    font-size: 11px;
    color: #111;
  }
  .receipt-invoice__inline--under-title {
    justify-content: center;
    margin: 0 0 10px;
    border-top: none;
    padding-top: 0;
  }
  .receipt-invoice__inline span {
    white-space: nowrap;
  }
  .receipt-invoice__lines {
    margin: 0 0 0;
  }
  .receipt-invoice__line {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    padding: 7px 2px;
    border-bottom: 1px solid #cfcfcf;
    font-size: 12px;
    color: #111;
  }
  .receipt-invoice__line > span:first-child {
    flex: 1;
    min-width: 0;
  }
  .receipt-invoice__line > strong {
    flex-shrink: 0;
    white-space: nowrap;
    font-weight: 700;
    text-align: right;
  }
  .receipt-invoice__line--head {
    font-weight: 700;
    color: #fff;
    background: #3e6640 !important;
    border-bottom: 1px solid #3e6640;
    padding: 8px 10px;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .receipt-invoice__line--head > span,
  .receipt-invoice__line--head > strong {
    color: #fff !important;
  }
  .receipt-invoice__line--section {
    justify-content: center;
    font-weight: 700;
    background: #f3f3f3;
    border-bottom: 1px solid #bdbdbd;
  }
  .receipt-invoice__line--summary {
    font-weight: 600;
  }
  .receipt-invoice__line--discount > strong {
    color: #e65100;
  }
  .receipt-invoice__cols {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
    margin-bottom: 0;
  }
  .receipt-invoice__box {
    border: 1px solid #bdbdbd;
    padding: 12px 14px;
    border-radius: 2px;
    background: #fff;
  }
  .receipt-invoice__doc-title {
    margin: 18px 0 12px;
    text-align: center;
    font-size: 16px;
    font-weight: 800;
    color: #c62828;
    text-decoration: underline;
    letter-spacing: 0.02em;
  }
  .receipt-invoice__table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    margin-bottom: 0;
  }
  .receipt-invoice__table thead th {
    background: #3e6640 !important;
    color: #ffffff !important;
    font-weight: 700;
    padding: 9px 10px;
    text-align: left;
    border: 1px solid #3e6640;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .receipt-invoice__table thead th:nth-child(2),
  .receipt-invoice__table thead th:nth-child(3),
  .receipt-invoice__table thead th:nth-child(4) {
    text-align: center;
    min-width: 95px;
  }
  .receipt-invoice__table tbody td {
    padding: 9px 10px;
    border: 1px solid #bdbdbd;
    vertical-align: middle;
    color: #111;
    background: #fff;
  }
  .receipt-invoice__table tbody td:nth-child(2),
  .receipt-invoice__table tbody td:nth-child(3),
  .receipt-invoice__table tbody td:nth-child(4) {
    text-align: center;
    white-space: nowrap;
  }
  .receipt-invoice__table .receipt-invoice__summary td {
    background: #fff;
    border: 1px solid #bdbdbd;
    font-weight: 600;
    padding: 8px 10px;
  }
  .receipt-invoice__table .receipt-invoice__summary td:first-child {
    text-align: right;
    color: #333;
  }
  .receipt-invoice__table .receipt-invoice__summary td:last-child {
    text-align: center;
    font-weight: 700;
  }
  .receipt-invoice__table .receipt-invoice__summary--discount td:last-child {
    color: #e65100;
    font-weight: 700;
  }
  .receipt-invoice__table--exams thead th:nth-child(2) {
    text-align: center;
    min-width: 120px;
  }
  .receipt-invoice__table--exams tbody td:nth-child(2),
  .receipt-invoice__table--exams .receipt-invoice__summary td:last-child {
    text-align: center;
    white-space: nowrap;
  }
  .receipt-invoice__table--exams .receipt-invoice__summary td:first-child {
    text-align: right;
    font-weight: 600;
    color: #333;
  }
  .receipt-invoice__total-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
    padding: 12px 14px;
    background: #3e6640 !important;
    color: #ffffff !important;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
    border: 1px solid #3e6640;
  }
  .receipt-invoice__total-bar span,
  .receipt-invoice__total-bar strong {
    font-size: 14px;
    font-weight: 800;
    letter-spacing: 0.02em;
    color: #ffffff !important;
    white-space: nowrap;
  }
  .receipt-invoice__total-bar strong {
    font-size: 15px;
  }
  .receipt-invoice__thanks {
    margin: 20px 0 0;
    text-align: center;
    font-size: 13px;
    font-weight: 600;
    font-style: italic;
    color: #3e6640;
  }
  .receipt-invoice__kind-comment {
    margin: 10px 0 0;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid #e2e8f0;
    background: #f8fafc;
    font-size: 11px;
    line-height: 1.45;
    color: #334155;
    white-space: pre-wrap;
  }
  .receipt-invoice__kind-comment strong {
    display: block;
    margin-bottom: 4px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #64748b;
  }

  /* Facture examen — format A5 */
  .receipt-invoice--exam-a5 .receipt-invoice__head-top {
    min-height: 58px;
    margin-bottom: 6px;
    padding: 0 62px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__logo {
    width: 58px;
    height: 58px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__clinic-name {
    font-size: 11px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__clinic-ar {
    margin-bottom: 4px;
    font-size: 11px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__contact-box {
    padding: 6px 8px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__contact {
    font-size: 9px;
    line-height: 1.35;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__dash {
    margin: 10px 0;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__cols {
    gap: 10px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__box {
    padding: 8px 10px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__field {
    margin-bottom: 4px;
    font-size: 10px;
    line-height: 1.35;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__doc-title {
    margin: 10px 0 8px;
    font-size: 13px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__table {
    font-size: 10px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__table thead th {
    padding: 6px 8px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__table tbody td,
  .receipt-invoice--exam-a5 .receipt-invoice__table .receipt-invoice__summary td {
    padding: 5px 7px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__total-bar {
    padding: 8px 10px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__total-bar span,
  .receipt-invoice--exam-a5 .receipt-invoice__total-bar strong {
    font-size: 11px;
  }
  .receipt-invoice--exam-a5 .receipt-invoice__thanks {
    margin-top: 12px;
    font-size: 11px;
  }

  /* 4+ examens */
  .receipt-invoice--exam-a5.receipt-invoice--compact .receipt-invoice__field {
    font-size: 9px;
    margin-bottom: 3px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--compact .receipt-invoice__doc-title {
    margin: 8px 0 6px;
    font-size: 12px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--compact .receipt-invoice__table {
    font-size: 9px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--compact .receipt-invoice__table thead th,
  .receipt-invoice--exam-a5.receipt-invoice--compact .receipt-invoice__table tbody td,
  .receipt-invoice--exam-a5.receipt-invoice--compact .receipt-invoice__table .receipt-invoice__summary td {
    padding: 4px 6px;
  }

  /* 7+ examens */
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__head-top {
    min-height: 48px;
    padding: 0 52px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__logo {
    width: 48px;
    height: 48px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__clinic-name,
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__clinic-ar {
    font-size: 10px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__contact {
    font-size: 8px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__dash {
    margin: 8px 0;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__box {
    padding: 6px 8px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__field {
    font-size: 8.5px;
    margin-bottom: 2px;
    line-height: 1.25;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__doc-title {
    margin: 6px 0 5px;
    font-size: 11px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__table {
    font-size: 8.5px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__table thead th,
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__table tbody td,
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__table .receipt-invoice__summary td {
    padding: 3px 5px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__total-bar {
    padding: 6px 8px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__total-bar span,
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__total-bar strong {
    font-size: 10px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__thanks {
    margin-top: 8px;
    font-size: 10px;
  }

  /* 10+ examens */
  .receipt-invoice--exam-a5.receipt-invoice--dense-xl .receipt-invoice__head-top {
    min-height: 42px;
    padding: 0 46px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense-xl .receipt-invoice__logo {
    width: 42px;
    height: 42px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense-xl .receipt-invoice__field {
    font-size: 8px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense-xl .receipt-invoice__doc-title {
    font-size: 10px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense-xl .receipt-invoice__table {
    font-size: 7.5px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense-xl .receipt-invoice__table tbody td:first-child {
    word-break: break-word;
    line-height: 1.2;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense-xl .receipt-invoice__table thead th,
  .receipt-invoice--exam-a5.receipt-invoice--dense-xl .receipt-invoice__table tbody td,
  .receipt-invoice--exam-a5.receipt-invoice--dense-xl .receipt-invoice__table .receipt-invoice__summary td {
    padding: 2px 4px;
  }

  .receipt-invoice__type-header {
    font-weight: 700;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .receipt-invoice__type-header--examen {
    background: #e8f5e9 !important;
    color: #2e7d32;
  }
  .receipt-invoice__type-header--radio {
    background: #e3f2fd !important;
    color: #1565c0;
  }
  .receipt-invoice__type-header--echo {
    background: #fce4ec !important;
    color: #c2185b;
  }
  .receipt-invoice__type-header--odonto {
    background: #fff3e0 !important;
    color: #e65100;
  }
  .receipt-invoice__exam-row--examen {
    border-left: 3px solid #2e7d32;
    padding-left: 8px;
  }
  .receipt-invoice__exam-row--radio {
    border-left: 3px solid #1565c0;
    padding-left: 8px;
  }
  .receipt-invoice__exam-row--echo {
    border-left: 3px solid #c2185b;
    padding-left: 8px;
  }
  .receipt-invoice__exam-row--odonto {
    border-left: 3px solid #e65100;
    padding-left: 8px;
  }

  .receipt-invoice--exam-a5 .receipt-invoice__line {
    font-size: 11px;
    padding: 5px 2px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--compact .receipt-invoice__line {
    font-size: 10px;
    padding: 4px 2px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense .receipt-invoice__line {
    font-size: 9px;
    padding: 3px 2px;
  }
  .receipt-invoice--exam-a5.receipt-invoice--dense-xl .receipt-invoice__line {
    font-size: 8px;
    padding: 2px 2px;
  }

  .receipt-invoice__doc-title--examen {
    color: #2e7d32 !important;
  }
  .receipt-invoice__doc-title--radio {
    color: #1565c0 !important;
  }
  .receipt-invoice__doc-title--echo {
    color: #c2185b !important;
  }
  .receipt-invoice__doc-title--odonto {
    color: #e65100 !important;
  }
  .receipt-invoice--kind-examen .receipt-invoice__total-bar {
    background: #2e7d32 !important;
    border-color: #2e7d32;
  }
  .receipt-invoice--kind-radio .receipt-invoice__total-bar {
    background: #1565c0 !important;
    border-color: #1565c0;
  }
  .receipt-invoice--kind-echo .receipt-invoice__total-bar {
    background: #c2185b !important;
    border-color: #c2185b;
  }
  .receipt-invoice--kind-odonto .receipt-invoice__total-bar {
    background: #e65100 !important;
    border-color: #e65100;
  }

  /* Ticket thermique 80 mm — portrait (hauteur > largeur), jamais "auto"/A4. */
  @page print-thermal {
    size: 80mm 110mm;
    margin: 0;
  }
  body.print-thermal {
    page: print-thermal;
    max-width: 80mm;
    width: 80mm;
    margin: 0 !important;
    /* Peu de marge : le papier 80 mm a déjà une zone non imprimable matérielle */
    padding: 0.5mm 1.5mm 2mm !important;
    min-height: 0 !important;
    height: auto !important;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 11px;
    font-weight: 700;
    line-height: 1.3;
    color: #000 !important;
    overflow: visible !important;
    -webkit-font-smoothing: none;
    text-rendering: geometricPrecision;
    print-color-adjust: exact;
    -webkit-print-color-adjust: exact;
  }
  body.print-thermal .thermal-receipt {
    width: 100%;
    margin: 0;
    padding: 0;
  }
  body.print-thermal .thermal-receipt__cut {
    display: block;
    height: 0;
    margin: 0;
    padding: 0;
    border: 0;
    overflow: hidden;
    line-height: 0;
    font-size: 0;
  }
  body.print-thermal .thermal-receipt__head {
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    text-align: left;
    margin-bottom: 2px;
  }
  body.print-thermal .thermal-receipt__brand {
    flex: 1;
    min-width: 0;
    text-align: left;
  }
  body.print-thermal .thermal-receipt__logo {
    display: block;
    width: 32px;
    height: 32px;
    object-fit: contain;
    margin: 0;
    flex-shrink: 0;
  }
  body.print-thermal .thermal-receipt__name-ar {
    margin: 0;
    font-size: 10px;
    font-weight: 600;
    font-family: 'Noto Naskh Arabic', 'Amiri', Tahoma, Arial, sans-serif;
    line-height: 1.2;
  }
  body.print-thermal .thermal-receipt__name {
    margin: 1px 0 0;
    font-size: 9px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.01em;
    line-height: 1.2;
  }
  body.print-thermal .thermal-receipt__contact {
    margin: 1px 0 0;
    font-size: 8px;
    font-weight: 400;
    line-height: 1.2;
  }
  body.print-thermal .thermal-receipt__rule {
    border: 0;
    border-top: 1px dashed #000;
    margin: 3px 0;
  }
  body.print-thermal .thermal-receipt__title-row {
    margin: 2px 0 1px;
  }
  body.print-thermal .thermal-receipt__title {
    margin: 0;
    font-size: 10px;
    font-weight: 600;
    text-align: left;
    text-transform: uppercase;
    letter-spacing: 0.02em;
    line-height: 1.2;
  }
  body.print-thermal .thermal-receipt__subtitle {
    display: none;
  }
  body.print-thermal .thermal-receipt__datetime {
    margin: 1px 0 0;
    font-size: 9px;
    font-weight: 400;
    text-align: left;
    line-height: 1.2;
  }
  body.print-thermal .thermal-receipt__title + .thermal-receipt__subtitle + .thermal-receipt__inline,
  body.print-thermal .thermal-receipt__subtitle + .thermal-receipt__inline {
    justify-content: flex-start;
    border-top: none;
    margin-top: 2px;
    margin-bottom: 0;
    padding-bottom: 0;
  }
  body.print-thermal .thermal-receipt table {
    width: 100%;
    border-collapse: collapse;
    margin: 3px 0;
    font-size: 9px;
    font-weight: 400;
  }
  body.print-thermal .thermal-receipt th,
  body.print-thermal .thermal-receipt td {
    border: none;
    border-bottom: 1px dotted #666;
    padding: 2px 0;
    vertical-align: top;
    text-align: left;
  }
  body.print-thermal .thermal-receipt th {
    font-weight: 500;
    width: auto;
    padding-right: 0.35em;
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt td {
    text-align: left;
    white-space: normal;
  }
  body.print-thermal .print-invoice-page {
    page-break-after: always;
    break-after: page;
  }
  body.print-thermal .print-invoice-page:last-child {
    page-break-after: auto;
    break-after: auto;
  }
  body.print-thermal .print-invoice-page + .print-invoice-page {
    margin-top: 8px;
  }
  body.print-thermal .thermal-receipt__thanks {
    margin: 4px 0 0;
    text-align: center;
    font-size: 9px;
    font-weight: 500;
  }
  body.print-thermal .thermal-receipt__note {
    margin: 3px 0 0;
    font-size: 9px;
    font-weight: 400;
  }
  body.print-thermal .thermal-receipt__note--kine {
    font-weight: 600;
    line-height: 1.35;
    text-align: center;
  }
  body.print-thermal .thermal-receipt__note--kine span {
    display: block;
  }
  body.print-thermal .thermal-receipt__note--kine [dir="rtl"] {
    font-family: Arial, 'Noto Naskh Arabic', Tahoma, sans-serif;
  }
  body.print-thermal .thermal-receipt__fields {
    margin: 3px 0;
  }
  body.print-thermal .thermal-receipt__row,
  body.print-thermal .thermal-receipt__line {
    display: flex;
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px;
    direction: ltr;
    margin: 2px 0;
    font-size: 9px;
    font-weight: 400;
    text-align: left;
    white-space: normal;
  }
  body.print-thermal .thermal-receipt__line {
    padding: 2px 0;
    border-bottom: 1px dotted #000;
  }
  body.print-thermal .thermal-receipt__label-fr {
    flex: 1 1 0;
    min-width: 0;
    text-align: left;
    direction: ltr;
    unicode-bidi: isolate;
  }
  body.print-thermal .thermal-receipt__value {
    flex: 0 1 auto;
    max-width: 42%;
    text-align: center;
    font-weight: 500;
    direction: ltr !important;
    unicode-bidi: isolate;
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt__label-ar {
    flex: 1 1 0;
    min-width: 0;
    text-align: right;
    direction: rtl;
    unicode-bidi: isolate;
    font-family: 'Noto Naskh Arabic', 'Amiri', Tahoma, Arial, sans-serif;
  }
  body.print-thermal .thermal-receipt__row--stack {
    display: flex;
  }
  body.print-thermal .thermal-receipt__inline {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 10px;
    margin: 4px 0;
    padding: 3px 0;
    border-top: 1px solid #000;
    border-bottom: 1px solid #000;
    font-size: 9px;
    font-weight: 500;
    line-height: 1.3;
    justify-content: flex-start;
    text-align: left;
  }
  body.print-thermal .thermal-receipt__inline span {
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt__lines {
    margin: 3px 0;
  }
  body.print-thermal .thermal-receipt__line--head {
    font-weight: 600;
    border-bottom: 1px solid #000;
  }
  body.print-thermal .thermal-receipt__line--section {
    font-weight: 600;
    margin-top: 3px;
    border-bottom: 1px solid #000;
  }
  body.print-thermal .thermal-receipt__line--total {
    font-weight: 600;
    border-bottom: none;
    border-top: 1px solid #000;
    margin-top: 2px;
    padding-top: 3px;
  }
  body.print-thermal .thermal-receipt__title-bi {
    display: flex;
    flex-direction: row;
    justify-content: space-between;
    align-items: baseline;
    gap: 4px;
    direction: ltr;
  }
  body.print-thermal .thermal-receipt__title--fr {
    flex: 1;
    text-align: left;
    text-transform: uppercase;
  }
  body.print-thermal .thermal-receipt__title--ar {
    flex: 1;
    text-align: right;
    text-transform: none;
    font-family: 'Noto Naskh Arabic', 'Amiri', Tahoma, Arial, sans-serif;
  }
  body.print-thermal .thermal-receipt__subtitle-no {
    margin: 1px 0 0;
    font-size: 9px;
    font-weight: 500;
    text-align: center;
    direction: ltr;
    unicode-bidi: isolate;
  }
  body.print-thermal .thermal-receipt__datetime {
    text-align: center !important;
    direction: ltr !important;
    unicode-bidi: isolate;
  }

  /* Tickets thermiques — Arial, titre + n° + logo.
     Ne pas dépasser font-weight 700 : sous Windows, Arial 800/900 = Arial Black (texte bouché/flou en thermique). */
  body.print-thermal .thermal-receipt--ticket {
    font-family: Arial, Helvetica, sans-serif !important;
    font-size: 11px;
    line-height: 1.3;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__ticket-head {
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 2px;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__ticket-head-text {
    flex: 1;
    min-width: 0;
    text-align: left;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__ticket-title-line {
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__title,
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__title--fr {
    font-family: Arial, Helvetica, sans-serif !important;
    font-size: 12px;
    font-weight: 700;
    margin: 0;
    text-transform: none;
    letter-spacing: 0;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__subtitle-no {
    font-family: Arial, Helvetica, sans-serif !important;
    font-size: 11px;
    font-weight: 700;
    margin: 0;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__contact {
    font-family: Arial, Helvetica, sans-serif !important;
    font-size: 9px;
    margin: 2px 0 0;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__logo {
    width: 64px;
    height: 64px;
    flex-shrink: 0;
    object-fit: contain;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__row,
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__line {
    font-family: Arial, Helvetica, sans-serif !important;
    font-size: 10px;
    margin: 3px 0;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__label-ar {
    font-family: Arial, Helvetica, sans-serif !important;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__value {
    font-size: 10px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__line--total,
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__row--total {
    font-size: 12px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__thanks {
    font-size: 11px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--ticket .thermal-receipt__note {
    font-size: 9px;
  }

  /* Réception : consultation + examens + externe — Arial noir gras (comme pharmacie). */
  body.print-thermal .thermal-receipt--reception,
  body.print-thermal .thermal-receipt--reception *,
  body.print-thermal .thermal-receipt--external,
  body.print-thermal .thermal-receipt--external *,
  body.print-thermal .thermal-receipt--exam,
  body.print-thermal .thermal-receipt--exam * {
    font-family: Arial, Helvetica, sans-serif !important;
    color: #000 !important;
    -webkit-font-smoothing: none;
    print-color-adjust: exact;
    -webkit-print-color-adjust: exact;
  }
  body.print-thermal .thermal-receipt--reception.thermal-receipt--ticket,
  body.print-thermal .thermal-receipt--external.thermal-receipt--ticket,
  body.print-thermal .thermal-receipt--exam.thermal-receipt--ticket {
    font-size: 12px;
    font-weight: 700;
    line-height: 1.35;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__title,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__title--fr,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__title--ar,
  body.print-thermal .thermal-receipt--external .thermal-receipt__title,
  body.print-thermal .thermal-receipt--external .thermal-receipt__title--fr,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__title,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__title--fr {
    color: #000 !important;
    font-size: 15px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__subtitle-no,
  body.print-thermal .thermal-receipt--external .thermal-receipt__subtitle-no,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__subtitle-no {
    color: #000 !important;
    font-size: 12px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__contact,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__name,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__name-ar,
  body.print-thermal .thermal-receipt--external .thermal-receipt__contact,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__contact {
    color: #000 !important;
    font-size: 10px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__row,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__line,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__label-locale,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__label-fr,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__label-ar,
  body.print-thermal .thermal-receipt--external .thermal-receipt__row,
  body.print-thermal .thermal-receipt--external .thermal-receipt__line,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__row,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__line {
    color: #000 !important;
    font-size: 12px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__value,
  body.print-thermal .thermal-receipt--external .thermal-receipt__value,
  body.print-thermal .thermal-receipt--external .thermal-receipt__item-amount,
  body.print-thermal .thermal-receipt--external .thermal-receipt__item-name,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__value,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__item-amount,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__item-name {
    color: #000 !important;
    font-size: 13px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__line--total,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__row--total,
  body.print-thermal .thermal-receipt--external .thermal-receipt__line--total,
  body.print-thermal .thermal-receipt--external .thermal-receipt__row--total,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__line--total,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__row--total {
    color: #000 !important;
    font-size: 14px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__thanks,
  body.print-thermal .thermal-receipt--external .thermal-receipt__thanks,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__thanks {
    color: #000 !important;
    font-size: 13px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__note,
  body.print-thermal .thermal-receipt--external .thermal-receipt__note,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__note {
    color: #000 !important;
    font-size: 11px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--external .thermal-receipt__line--section,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__line--section {
    color: #000 !important;
    font-size: 12px;
    font-weight: 700;
    border-bottom: 1px solid #000;
    margin-top: 4px;
  }

  /* Reçu hospitalisation — même densité Arial noir que pharmacie / réception. */
  body.print-thermal .thermal-receipt--hospitalization,
  body.print-thermal .thermal-receipt--hospitalization * {
    color: #000 !important;
    -webkit-font-smoothing: none;
    print-color-adjust: exact;
    -webkit-print-color-adjust: exact;
  }
  body.print-thermal .thermal-receipt--hospitalization.thermal-receipt--ticket {
    font-family: Arial, Helvetica, sans-serif !important;
    color: #000 !important;
    font-size: 12px;
    font-weight: 700;
    line-height: 1.35;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__title,
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__title--fr,
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__title--ar {
    color: #000 !important;
    font-size: 15px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__title--ar,
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__label-ar,
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__thanks--bi [lang="ar"] {
    font-family: Tahoma, 'Segoe UI', 'Traditional Arabic', sans-serif !important;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__subtitle-no {
    color: #000 !important;
    font-size: 12px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__contact {
    color: #000 !important;
    font-size: 10px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__row,
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__line {
    color: #000 !important;
    font-size: 12px;
    font-weight: 700;
    margin: 3px 0;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__value {
    color: #000 !important;
    font-size: 13px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__line--total,
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__row--total {
    color: #000 !important;
    font-size: 14px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__thanks {
    color: #000 !important;
    font-size: 13px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__thanks--bi {
    display: flex;
    flex-direction: row;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    margin: 4px 0 0;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__ticket-title-line {
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
  }
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__title-bi {
    width: 100%;
  }

  /* Ticket clôture de journée (réception) — format Cumul vente */
  body.print-thermal .thermal-receipt--day-closure.thermal-receipt--ticket {
    font-size: 13px;
    line-height: 1.3;
  }
  body.print-thermal .thermal-receipt--day-closure .thermal-receipt__name {
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__period {
    margin: 6px 0 4px;
    font-size: 13px;
    font-weight: 700;
    text-align: center;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__filter {
    margin: 0 0 2px;
    font-size: 12px;
    font-weight: 700;
    text-align: center;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__table {
    width: 100%;
    border-collapse: collapse;
    margin: 4px 0;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__table thead th {
    font-size: 12px;
    font-weight: 700;
    border-bottom: 1px solid #000;
    padding: 2px 0;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__table .col-qty,
  body.print-thermal .thermal-receipt--day-closure .day-closure__table .col-total,
  body.print-thermal .thermal-receipt--day-closure .day-closure__table thead th.col-qty,
  body.print-thermal .thermal-receipt--day-closure .day-closure__table thead th.col-total {
    text-align: right;
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__table td {
    padding: 3px 0;
    vertical-align: top;
    border-bottom: 1px dotted #999;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__service-fr {
    display: block;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__service-ar {
    display: block;
    font-size: 11px;
    opacity: 0.9;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__group td {
    padding: 5px 0 2px;
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.04em;
    border-bottom: 1px solid #000;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__opservice td {
    padding: 4px 0 1px;
    font-size: 12px;
    font-weight: 800;
    border-bottom: none;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__opact td.col-service {
    padding-inline-start: 12px;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__group-ar {
    font-size: 11px;
    font-weight: 800;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__table td.col-service {
    padding-inline-start: 6px;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__group td.col-service,
  body.print-thermal .thermal-receipt--day-closure .day-closure__grand-total td.col-service {
    padding-inline-start: 0;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__subtotal td {
    font-weight: 800;
    border-bottom: 1px solid #000;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__grand-total td {
    padding-top: 5px;
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 0.02em;
    border-top: 1px solid #000;
    border-bottom: none;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals {
    margin-top: 4px;
  }
  /* Session arabe : rappel du montant en FCFA sous le montant en rial. */
  body.print-thermal .thermal-receipt--day-closure .day-closure__fcfa {
    display: block;
    font-size: 10px;
    font-weight: 600;
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line strong {
    text-align: right;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin: 2px 0;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line span,
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line strong {
    font-size: 12px;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line--sub {
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line--total {
    margin-top: 4px;
    border-top: 1px solid #000;
    padding-top: 4px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line--share {
    margin-top: 4px;
    border-top: 1px dashed #000;
    padding-top: 4px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__footer {
    margin-top: 8px;
    font-size: 11px;
    text-align: center;
  }

  /* Ligne article : nom à gauche, montant à droite (sans colonne AR vide). */
  body.print-thermal .thermal-receipt__line--item {
    display: flex;
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    padding: 2px 0;
    border-bottom: 1px dotted #000;
  }
  body.print-thermal .thermal-receipt__item-name {
    flex: 1 1 auto;
    min-width: 0;
    text-align: left;
    direction: ltr;
    unicode-bidi: isolate;
  }
  body.print-thermal .thermal-receipt__item-amount {
    flex: 0 0 auto;
    text-align: right;
    white-space: nowrap;
    font-weight: 700;
    direction: ltr !important;
    unicode-bidi: isolate;
  }

  /* Tickets thermiques en arabe : RTL local (chiffres / tél. restent LTR isolés). */
  body.print-thermal .thermal-receipt--rtl {
    direction: rtl;
    text-align: right;
  }
  body.print-thermal .thermal-receipt--rtl .thermal-receipt__ticket-head-text {
    text-align: right;
  }
  body.print-thermal .thermal-receipt--rtl .thermal-receipt__title,
  body.print-thermal .thermal-receipt--rtl .thermal-receipt__title--fr {
    text-align: right;
    text-transform: none;
  }
  body.print-thermal .thermal-receipt--rtl .thermal-receipt__thanks,
  body.print-thermal .thermal-receipt--rtl .thermal-receipt__line--section,
  body.print-thermal .thermal-receipt--rtl .thermal-receipt__label-locale {
    font-family: Arial, 'Noto Naskh Arabic', Tahoma, sans-serif;
  }
  body.print-thermal .thermal-receipt--rtl .thermal-receipt__thanks {
    text-align: center;
  }
  body.print-thermal .thermal-receipt__row--locale {
    display: flex;
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin: 3px 0;
  }
  body.print-thermal .thermal-receipt__label-locale {
    flex: 1 1 auto;
    min-width: 0;
  }

  /* Tableau pharmacie : Produit | Qté | PU | PT + Total en pied */
  body.print-thermal .thermal-receipt__items-table {
    width: 100%;
    border-collapse: collapse;
    margin: 2px 0 0;
    font-family: Arial, Helvetica, sans-serif !important;
    font-size: 9px;
    table-layout: fixed;
  }
  body.print-thermal .thermal-receipt__items-table th,
  body.print-thermal .thermal-receipt__items-table td {
    border: none;
    padding: 2px 2px;
    vertical-align: top;
    font-family: Arial, Helvetica, sans-serif !important;
  }
  body.print-thermal .thermal-receipt__items-table thead th {
    font-weight: 700;
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt__items-table .col-product {
    width: 42%;
    text-align: left;
    word-wrap: break-word;
    overflow-wrap: anywhere;
  }
  body.print-thermal .thermal-receipt__items-table .col-qty {
    width: 12%;
    text-align: center;
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt__items-table .col-pu,
  body.print-thermal .thermal-receipt__items-table .col-pt {
    width: 23%;
    text-align: right;
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt__items-table tfoot td {
    border: none;
    font-weight: 700;
    padding-top: 3px;
  }
  body.print-thermal .thermal-receipt__items-table tfoot .col-total-label {
    text-align: left;
  }
  body.print-thermal .thermal-receipt__items-table tfoot .col-total-value {
    text-align: right;
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt__items-table tfoot tr.thermal-receipt__items-sub td {
    font-weight: 400;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__thanks {
    margin: 3px 0 0;
    padding: 0;
  }

  /* Ticket pharmacie — lisibilité renforcée (80 mm) */
  body.print-thermal .thermal-receipt--pharmacy.thermal-receipt--ticket {
    font-size: 12px;
    line-height: 1.35;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__title,
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__title--fr {
    font-size: 15px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__subtitle-no {
    font-size: 12px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__contact {
    font-size: 10px;
    font-weight: 600;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__row,
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__line {
    font-size: 11px;
    font-weight: 600;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__value {
    font-size: 12px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__items-table {
    font-size: 11px;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__items-table thead th {
    font-size: 11px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__items-table .col-product {
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__items-table tfoot td {
    font-size: 12px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__thanks {
    font-size: 13px;
    font-weight: 700;
  }

  /* Reçu consultation — plus grand pour la thermique 203 dpi. */
  body.print-thermal .thermal-receipt--reception.thermal-receipt--ticket {
    font-size: 14px;
    line-height: 1.4;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__title,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__title--fr,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__title--ar {
    font-size: 17px;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__subtitle-no {
    font-size: 14px;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__contact {
    font-size: 12px;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__row,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__line,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__label-locale,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__label-fr,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__label-ar {
    font-size: 14px;
    margin: 4px 0;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__value {
    font-size: 15px;
    flex: 1 1 auto;
    min-width: 0;
    max-width: none;
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: right !important;
  }  body.print-thermal .thermal-receipt--reception .thermal-receipt__label-locale {
    flex: 0 0 auto;
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__line--total,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__row--total {
    font-size: 16px;
  }
  body.print-thermal .thermal-receipt--reception .thermal-receipt__thanks {
    font-size: 15px;
  }

  /* Cumul / clôture de journée — texte plus grand, noir plein (pas de gris ni opacité). */
  body.print-thermal .thermal-receipt--day-closure,
  body.print-thermal .thermal-receipt--day-closure * {
    color: #000 !important;
    opacity: 1 !important;
  }
  body.print-thermal .thermal-receipt--day-closure.thermal-receipt--ticket {
    font-size: 14px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--day-closure .thermal-receipt__name {
    font-size: 16px;
  }
  body.print-thermal .thermal-receipt--day-closure .thermal-receipt__contact {
    font-size: 12px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__period {
    font-size: 15px;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__shift {
    color: #dc2626;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__filter {
    font-size: 13px;
    font-weight: 700;
    text-align: center;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__table,
  body.print-thermal .thermal-receipt--day-closure .day-closure__table td,
  body.print-thermal .thermal-receipt--day-closure .day-closure__table thead th {
    font-size: 14px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__table td {
    border-bottom: 1px dashed #000;
    padding: 4px 0;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__group td {
    padding: 6px 0 3px;
    font-size: 14px;
    font-weight: 800;
    border-bottom: 1px solid #000;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__opservice td {
    padding: 5px 0 1px;
    font-size: 14px;
    font-weight: 800;
    border-bottom: none;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__opact td.col-service {
    padding-inline-start: 12px;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__group-ar {
    font-size: 13px;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__grand-total td {
    font-size: 15px;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__table .col-service {
    width: 56%;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__table .col-qty {
    width: 14%;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__table .col-total {
    width: 30%;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__service-ar {
    font-size: 15px;
    margin-top: 1px;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line span,
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line strong {
    font-size: 14px;
    font-weight: 700;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line strong {
    flex-shrink: 0;
    white-space: nowrap;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__service-ar {
    text-align: right;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line--total span,
  body.print-thermal .thermal-receipt--day-closure .day-closure__totals-line--total strong {
    font-size: 16px;
  }
  body.print-thermal .thermal-receipt--day-closure .day-closure__footer {
    font-size: 12px;
    font-weight: 700;
  }

  /* Arabe sur thermique : Tahoma gras (installée sur Windows, lisible en petite taille).
     Arial / Noto Naskh (non chargée dans la fenêtre d'impression) rendent l'arabe fin ou illisible. */
  body.print-thermal .thermal-receipt[lang="ar"],
  body.print-thermal .thermal-receipt[lang="ar"] *,
  body.print-thermal .thermal-receipt [lang="ar"],
  body.print-thermal .thermal-receipt [lang="ar"] * {
    font-family: Tahoma, 'Segoe UI', Arial, sans-serif !important;
    font-weight: 700 !important;
    color: #000 !important;
    letter-spacing: 0 !important;
  }
  body.print-thermal .thermal-receipt__name-ar {
    font-size: 15px !important;
    line-height: 1.3;
  }
  body.print-thermal .thermal-receipt--reception[lang="ar"] .thermal-receipt__label-locale,
  body.print-thermal .thermal-receipt--reception [lang="ar"].thermal-receipt__thanks {
    font-size: 15px;
  }
`

import { EXAM_KIND_LABELS, EXAM_KIND_ORDER, type ExamKindSlug } from '@/lib/exam-catalog/types'
import { formatPatientAge, normalizePatientAgeUnit, type PatientAgeUnit } from '@/lib/patient-age'
import { resolveLabExamInvoiceDocTitle } from '@/lib/lab-exam-pending'

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** URL d’asset imprimable (logo) — relative → absolue, pour about:blank / blob. */
export function printAssetUrl(src: string): string {
  const value = String(src || '').trim()
  if (!value || /^(data:|blob:|https?:)/i.test(value)) return value
  if (typeof window === 'undefined') return value
  try {
    return new URL(value, window.location.href).href
  } catch {
    return value
  }
}

function printImgSrc(src: string): string {
  return escapeHtml(printAssetUrl(src))
}

function printDocumentBaseHref(): string {
  if (typeof window === 'undefined') return '/'
  try {
    return new URL('/', window.location.href).href
  } catch {
    return `${window.location.origin}/`
  }
}

function emptyExamLinesByKind(): Record<ExamKindSlug, LabExamInvoiceLine[]> {
  return Object.fromEntries(EXAM_KIND_ORDER.map((kind) => [kind, [] as LabExamInvoiceLine[]])) as Record<
    ExamKindSlug,
    LabExamInvoiceLine[]
  >
}

function thermalLabelWithColon(label: string) {
  const trimmed = label.trim()
  if (!trimmed) return ''
  return /[:：]\s*$/.test(trimmed) ? trimmed : `${trimmed} :`
}

/**
 * Ligne ticket : libellé FR à gauche · contenu (chiffre) au centre · libellé AR à droite.
 * `labelFr` = clé française (ex. « Montant ») — traduction AR automatique.
 */
export function thermalMetaRow(labelFr: string, value: string, labelAr?: string) {
  const fr = thermalLabelWithColon(labelFr)
  const arRaw = (labelAr ?? thermalAr(labelFr)).trim()
  const ar = arRaw ? thermalLabelWithColon(arRaw) : ''
  const arCell = ar
    ? `<span class="thermal-receipt__label-ar" dir="rtl" lang="ar">${escapeHtml(ar)}</span>`
    : `<span class="thermal-receipt__label-ar" aria-hidden="true"></span>`
  return `<div class="thermal-receipt__row">
  <span class="thermal-receipt__label-fr" dir="ltr">${escapeHtml(fr)}</span>
  <strong class="thermal-receipt__value" dir="ltr">${escapeHtml(value)}</strong>
  ${arCell}
</div>`
}

/** Ligne article ticket : libellé à gauche, montant à droite. */
export function thermalAmountRow(label: string, amount: string, options?: { total?: boolean }) {
  const totalClass = options?.total ? ' thermal-receipt__line--total' : ''
  return `<div class="thermal-receipt__line thermal-receipt__line--item${totalClass}">
  <span class="thermal-receipt__item-name" dir="ltr">${escapeHtml(label)}</span>
  <strong class="thermal-receipt__item-amount" dir="ltr">${escapeHtml(amount)}</strong>
</div>`
}

function isPrintArabic(): boolean {
  return getAppLocale() === 'ar'
}

export function thermalIsRtl() {
  return isPrintArabic()
}

/**
 * Ligne ticket suivant la langue UI (un seul libellé).
 * En arabe : RTL, montants isolés LTR. Les autres tickets thermiques restent bilingues FR/AR.
 */
export function thermalLocaleMetaRow(labelKey: string, value: string) {
  const rtl = isPrintArabic()
  const label = thermalLabelWithColon(t(labelKey))
  const rowDir = rtl ? 'rtl' : 'ltr'
  const labelDir = rtl ? 'rtl' : 'ltr'
  const lang = rtl ? ' lang="ar"' : ''
  return `<div class="thermal-receipt__row thermal-receipt__row--locale" dir="${rowDir}">
  <span class="thermal-receipt__label-locale" dir="${labelDir}"${lang}>${escapeHtml(label)}</span>
  <strong class="thermal-receipt__value" dir="ltr">${escapeHtml(value)}</strong>
</div>`
}

/** Ligne montant suivant la langue UI (noms d’examens : dir=auto pour FR/AR mélangés). */
export function thermalLocaleAmountRow(label: string, amount: string, options?: { total?: boolean }) {
  const rtl = isPrintArabic()
  const totalClass = options?.total ? ' thermal-receipt__line--total' : ''
  const rowDir = rtl ? 'rtl' : 'ltr'
  const lang = rtl ? ' lang="ar"' : ''
  return `<div class="thermal-receipt__line thermal-receipt__line--item${totalClass}" dir="${rowDir}">
  <span class="thermal-receipt__item-name" dir="auto"${lang}>${escapeHtml(label)}</span>
  <strong class="thermal-receipt__item-amount" dir="ltr">${escapeHtml(amount)}</strong>
</div>`
}

export function thermalTicketRootClass(extraClass = '') {
  const rtl = isPrintArabic() ? ' thermal-receipt--rtl' : ''
  return `thermal-receipt thermal-receipt--ticket ${extraClass}${rtl}`.replace(/\s+/g, ' ').trim()
}

export function thermalTicketDirAttrs() {
  return isPrintArabic() ? ' dir="rtl" lang="ar"' : ''
}

export function thermalThanksHtml(key = 'Merci de votre confiance') {
  const rtl = isPrintArabic()
  return `<p class="thermal-receipt__thanks"${rtl ? ' dir="rtl" lang="ar"' : ''}>${escapeHtml(t(key))}</p>`
}

/** Remerciement FR à gauche + AR à droite, indépendant de la langue UI. */
export function thermalThanksBiHtml(key = 'Merci de votre confiance') {
  const fr = translateUiLocale(key, 'fr')
  const ar = thermalAr(key)
  if (!ar) {
    return `<p class="thermal-receipt__thanks" dir="ltr">${escapeHtml(fr)}</p>`
  }
  return `<p class="thermal-receipt__thanks thermal-receipt__thanks--bi">
  <span dir="ltr">${escapeHtml(fr)}</span>
  <span dir="rtl" lang="ar">${escapeHtml(ar)}</span>
</p>`
}

export type PharmacyTicketLine = {
  name: string
  quantity: number
  unitPriceFcfa: number
  lineTotalFcfa: number
}

/** Tableau ticket pharmacie : Produit, Qté, PU, PT + Total (et réductions éventuelles) en pied. */
export function buildPharmacyTicketItemsTableHtml(options: {
  lines: PharmacyTicketLine[]
  totalFcfa: number
  grossTotalFcfa?: number
  reductionFcfa?: number
  reductionLabel?: string
}) {
  const fmt = formatFcfaShort
  const rows = options.lines
    .map(
      (line) => `<tr>
  <td class="col-product" dir="ltr"><strong>${escapeHtml(line.name)}</strong></td>
  <td class="col-qty" dir="ltr"><strong>${escapeHtml(String(line.quantity))}</strong></td>
  <td class="col-pu" dir="ltr"><strong>${escapeHtml(fmt(line.unitPriceFcfa))}</strong></td>
  <td class="col-pt" dir="ltr"><strong>${escapeHtml(fmt(line.lineTotalFcfa))}</strong></td>
</tr>`,
    )
    .join('')

  const reductionFcfa = options.reductionFcfa ?? 0
  const grossTotal = options.grossTotalFcfa ?? options.totalFcfa
  const reductionLabel = t(options.reductionLabel?.trim() || 'Réduction')
  const subRows =
    reductionFcfa > 0
      ? `<tr class="thermal-receipt__items-sub">
  <td class="col-total-label" colspan="3" dir="ltr">${escapeHtml(t('Sous-total'))}</td>
  <td class="col-total-value" dir="ltr">${escapeHtml(fmt(grossTotal))}</td>
</tr>
<tr class="thermal-receipt__items-sub">
  <td class="col-total-label" colspan="3" dir="ltr">${escapeHtml(reductionLabel)}</td>
  <td class="col-total-value" dir="ltr">- ${escapeHtml(fmt(reductionFcfa))}</td>
</tr>`
      : ''

  return `<table class="thermal-receipt__items-table" dir="ltr">
  <thead>
    <tr>
      <th class="col-product">${escapeHtml(t('Produit'))}</th>
      <th class="col-qty">${escapeHtml(t('Qté'))}</th>
      <th class="col-pu">${escapeHtml(t('PU'))}</th>
      <th class="col-pt">${escapeHtml(t('PT'))}</th>
    </tr>
  </thead>
  <tbody>
    ${rows}
  </tbody>
  <tfoot>
    ${subRows}
    <tr>
      <td class="col-total-label" colspan="3" dir="ltr">${escapeHtml(t('Total'))}</td>
      <td class="col-total-value" dir="ltr">${escapeHtml(fmt(options.totalFcfa))}</td>
    </tr>
  </tfoot>
</table>`
}

/** En-tête ticket : titre + n° à gauche, logo à droite. */
export function buildThermalTicketHeadHtml(options: {
  title: string
  titleAr?: string | null
  number?: string | null
  contact?: string
  logo?: string
  rtl?: boolean
}) {
  const title = options.title.trim()
  const titleAr = (options.titleAr ?? '').trim()
  const number = (options.number ?? '').trim()
  const contact = options.contact ?? `${CLINIC.city} · ${CLINIC.phones}`
  const logo = options.logo ?? CLINIC.logo
  const bilingual = Boolean(titleAr)
  const titleHtml = bilingual
    ? `<div class="thermal-receipt__title-bi">
      <h1 class="thermal-receipt__title thermal-receipt__title--fr" dir="ltr">${escapeHtml(title)}</h1>
      <h1 class="thermal-receipt__title thermal-receipt__title--ar" dir="rtl" lang="ar">${escapeHtml(titleAr)}</h1>
    </div>`
    : `<h1 class="thermal-receipt__title thermal-receipt__title--fr" dir="${options.rtl ? 'rtl' : 'ltr'}"${options.rtl ? ' lang="ar"' : ''}>${escapeHtml(title)}</h1>`
  return `<header class="thermal-receipt__ticket-head">
  <div class="thermal-receipt__ticket-head-text">
    <div class="thermal-receipt__ticket-title-line">
      ${titleHtml}
      ${number ? `<p class="thermal-receipt__subtitle-no" dir="ltr">${escapeHtml(number)}</p>` : ''}
    </div>
    <p class="thermal-receipt__contact" dir="ltr">${escapeHtml(contact)}</p>
  </div>
  <img src="${printImgSrc(logo)}" alt="" class="thermal-receipt__logo" />
</header>`
}

/** En-tête compact : infos à gauche, logo à droite (moins de papier). */
export function buildThermalClinicHeaderHtml(options?: {
  name?: string
  nameAr?: string
  contact?: string
  logo?: string
}) {
  const name = options?.name ?? CLINIC.shortName
  const nameAr = options?.nameAr ?? CLINIC.nameAr
  const contact = options?.contact ?? `${CLINIC.city} · ${CLINIC.phones}`
  const logo = options?.logo ?? CLINIC.logo
  return `<header class="thermal-receipt__head">
  <div class="thermal-receipt__brand">
    <p class="thermal-receipt__name-ar" dir="rtl" lang="ar">${escapeHtml(nameAr)}</p>
    <p class="thermal-receipt__name" dir="ltr">${escapeHtml(name)}</p>
    <p class="thermal-receipt__contact" dir="ltr">${escapeHtml(contact)}</p>
  </div>
    <img src="${printImgSrc(logo)}" alt="${escapeHtml(CLINIC.nameFr)}" class="thermal-receipt__logo" />
  </header>`
}

function buildGroupedExamInvoiceRows(examLines: LabExamInvoiceLine[]) {
  const summaryLines = summarizeExamLinesByPanel(examLines)
  const renderRow = (line: LabExamInvoiceLine, kind: ExamKindSlug) => `
      <div class="receipt-invoice__line receipt-invoice__exam-row receipt-invoice__exam-row--${kind}">
        <span>${escapeHtml(line.label)}</span>
        <strong>${formatFcfaPrint(line.amountFcfa)}</strong>
      </div>`

  if (summaryLines.length === 1) {
    const line = summaryLines[0]
    return renderRow(line, line.kind ?? 'examen')
  }

  const kinds = new Set(summaryLines.map((line) => line.kind ?? 'examen'))
  if (kinds.size === 1) {
    const kind = [...kinds][0] as ExamKindSlug
    return summaryLines.map((line) => renderRow(line, kind)).join('')
  }

  const grouped = emptyExamLinesByKind()
  for (const line of summaryLines) {
    grouped[line.kind ?? 'examen'].push(line)
  }

  return EXAM_KIND_ORDER.flatMap((kind) => {
    const lines = grouped[kind]
    if (!lines.length) return []
    const header = `
      <div class="receipt-invoice__line receipt-invoice__line--section receipt-invoice__type-header receipt-invoice__type-header--${kind}">
        <span>${escapeHtml(t(EXAM_KIND_LABELS[kind]))}</span>
      </div>`
    return header + lines.map((line) => renderRow(line, kind)).join('')
  }).join('')
}

export type ConsultationReceiptData = {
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

function patientAgeLabel(age?: number | null, ageUnit?: PatientAgeUnit | null) {
  return formatPatientAge(age, normalizePatientAgeUnit(ageUnit ?? undefined))
}

function formatGender(gender?: string | null) {
  if (gender === 'F') return t('Féminin')
  if (gender === 'M') return t('Masculin')
  return null
}

function parseReceiptDateTime(dateStr: string, shortDate = false) {
  const match = dateStr.match(
    /(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/,
  )
  const parsed = match
    ? new Date(
        Number(match[3]),
        Number(match[2]) - 1,
        Number(match[1]),
        Number(match[4] ?? 0),
        Number(match[5] ?? 0),
        Number(match[6] ?? 0),
      )
    : new Date(dateStr)
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed
  const receiptDate = formatReceiptDateFr(date)
  const receiptTime = formatReceiptTimeFr(date)
  const receiptTimeFull = formatReceiptTimeFr(date, true)

  return {
    date: shortDate
      ? receiptDate
      : date.toLocaleDateString('fr-FR', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        }),
    shortDate: receiptDate,
    time: receiptTimeFull,
    timeShort: receiptTime,
    /** Chiffres latins jj-mm-AAAA (tickets thermiques), même en session arabe. */
    latinShortDate: receiptDate,
    latinTime: receiptTimeFull,
    latinTimeShort: receiptTime,
  }
}

function labExamDensityClass(examCount: number) {
  if (examCount >= 10) return 'receipt-invoice--dense-xl'
  if (examCount >= 7) return 'receipt-invoice--dense'
  if (examCount >= 4) return 'receipt-invoice--compact'
  return ''
}

function receiptField(label: string, value: string) {
  return `<p class="receipt-invoice__field"><span class="receipt-invoice__label">${escapeHtml(t(label))} :</span> ${escapeHtml(value)}</p>`
}

function translateStatus(status: string) {
  return t(status)
}

export function buildConsultationReceiptHtml(data: ConsultationReceiptData): string {
  const rtl = isPrintArabic()
  const { latinShortDate, latinTimeShort } = parseReceiptDateTime(data.date, true)
  const consultNo = data.invoiceNumber ?? '—'
  const dateLabel = `${latinShortDate} ${latinTimeShort}`
  const grossFcfa = data.amount > 0 ? data.amount : data.total + Math.max(0, data.reduction)
  const reductionFcfa = Math.max(0, data.reduction)
  const netFcfa = data.total > 0 ? data.total : Math.max(0, grossFcfa - reductionFcfa)

  const metaRows = [
    thermalLocaleMetaRow('Date', dateLabel),
    thermalLocaleMetaRow('Patient', data.patientName),
    ...(data.patientCode ? [thermalLocaleMetaRow('Matricule', data.patientCode)] : []),
    thermalLocaleMetaRow('Médecin', data.doctorName),
    ...(data.processedBy ? [thermalLocaleMetaRow('Par', data.processedBy)] : []),
  ].join('')

  const priceRows = [
    thermalLocaleMetaRow('Prix consultation', formatFcfaPrint(grossFcfa)),
    ...(reductionFcfa > 0 ? [thermalLocaleMetaRow('Réduction', `- ${formatFcfaPrint(reductionFcfa)}`)] : []),
    thermalLocaleMetaRow('Net payé', formatFcfaPrint(netFcfa)),
  ].join('')
  const kineNonRefundableNote = data.isKinesitherapie
    ? `<p class="thermal-receipt__note thermal-receipt__note--kine">
        <span dir="ltr" lang="fr">Le montant indiqué sur ce reçu n’est pas remboursable si le patient arrête les séances prévues avant leur terme.</span>
        <span dir="rtl" lang="ar">المبلغ المذكور في هذا الإيصال غير قابل للاسترداد إذا أوقف المريض الجلسات قبل إتمامها.</span>
      </p>`
    : ''

  return `
<div class="${thermalTicketRootClass('thermal-receipt--reception')}"${thermalTicketDirAttrs()}>
  ${buildThermalTicketHeadHtml({ title: t('Reçu de consultation'), number: consultNo, rtl })}
  <hr class="thermal-receipt__rule" />

  <div class="thermal-receipt__fields">
    ${metaRows}
  </div>

  <hr class="thermal-receipt__rule" />
  <div class="thermal-receipt__fields">
    ${priceRows}
  </div>

  <hr class="thermal-receipt__rule" />
  ${kineNonRefundableNote}
  ${thermalThanksHtml()}
</div>`
}

/** Sections du cumul, dans l'ordre d'impression. */
export type DayClosureLineGroup =
  | 'consultation'
  | 'operation'
  | 'exam'
  | 'hospitalization'
  | 'other'

export type DayClosureServiceLine = {
  label: string
  qty: number
  totalFcfa: number
  group?: DayClosureLineGroup
}

export const DAY_CLOSURE_GROUPS: { id: DayClosureLineGroup; label: string }[] = [
  { id: 'consultation', label: 'Consultations' },
  { id: 'operation', label: 'Opérations' },
  { id: 'exam', label: 'Examens' },
  { id: 'hospitalization', label: 'Hospitalisation' },
  { id: 'other', label: 'Autres prestations' },
]

export type DayClosureReceiptData = {
  businessDate: string
  businessDateTo?: string | null
  closedAt: string
  receptionistName: string
  receptionistUsername?: string | null
  shiftLabel?: string | null
  collectedFcfa: number
  expensesFcfa: number
  netFcfa: number
  visitsToday: number
  registeredToday: number
  consultationsFcfa?: number
  examsFcfa?: number
  surgeryFcfa?: number
  hospitalizationFcfa?: number
  serviceLines?: DayClosureServiceLine[]
  reductionFcfa?: number
  saleFcfa?: number
  /** Filtres appliqués (libellé i18n + valeur), imprimés sous la période. */
  filterLines?: { label: string; value: string }[]
  /** Présent sur le cumul des enregistrements : part médecins. */
  doctorShareFcfa?: number | null
  /** Part clinique imprimée. Absente : encaissé moins la part médecins. */
  clinicShareFcfa?: number | null
}

function formatDayClosureShortDate(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (match) return `${match[3]}-${match[2]}-${match[1]}`
  const d = new Date(`${isoDate}T12:00:00`)
  if (Number.isNaN(d.getTime())) return isoDate
  return formatReceiptDateFr(d)
}

function formatDayClosureAmount(amount: number): string {
  return formatFcfaShort(amount)
}

/** Montant d'un cumul : en session arabe, rial puis rappel en FCFA sur une 2e ligne. */
function dayClosureAmountHtml(amount: number, display = formatDayClosureAmount(amount)): string {
  const { fcfa } = formatFcfaDual(amount)
  return fcfa
    ? `${escapeHtml(display)}<small class="day-closure__fcfa">${escapeHtml(fcfa)}</small>`
    : escapeHtml(display)
}

/** « Opération — Gynécologie » ou « Gynécologie (Césarienne) » → service + acte. */
function splitOperationReceiptLabel(label: string): { service: string; act: string | null } {
  const cleaned = label.replace(/^Opération\s*[—–-]\s*/u, '').trim()
  const match = cleaned.match(/^(.*)\s+\(([^)]+)\)\s*$/)
  if (!match) return { service: cleaned || label.trim(), act: null }
  const service = match[1].trim()
  const act = match[2].trim()
  if (!service) return { service: cleaned, act: null }
  return { service, act: act || null }
}

function buildDayClosureGroupHeaderHtml(label: string): string {
  const fr = translateUiLocale(label, 'fr')
  const ar = thermalAr(fr)
  const arHtml = ar
    ? ` <span class="day-closure__group-ar" dir="rtl" lang="ar">${escapeHtml(ar)}</span>`
    : ''
  return `<tr class="day-closure__group">
  <td class="col-service" colspan="3" dir="ltr">${escapeHtml(fr)}${arHtml}</td>
</tr>`
}

function buildDayClosureServiceHeadHtml(service: string): string {
  return `<tr class="day-closure__opservice">
  <td class="col-service" colspan="3" dir="ltr">${escapeHtml(service)}</td>
</tr>`
}

function buildOperationSectionHtml(lines: DayClosureServiceLine[]): string {
  const fr = (key: string) => translateUiLocale(key, 'fr')
  const byService = new Map<string, Map<string, DayClosureServiceLine>>()
  for (const line of lines) {
    const { service, act } = splitOperationReceiptLabel(line.label)
    const acts = byService.get(service) ?? new Map<string, DayClosureServiceLine>()
    const actKey = act ?? ''
    const existing = acts.get(actKey)
    if (existing) {
      existing.qty += line.qty
      existing.totalFcfa += line.totalFcfa
    } else {
      acts.set(actKey, { ...line, label: act || service, qty: line.qty, totalFcfa: line.totalFcfa })
    }
    byService.set(service, acts)
  }

  const rows = [buildDayClosureGroupHeaderHtml('Opérations')]
  for (const [service, acts] of byService) {
    const items = [...acts.entries()]
    const onlyService = items.length === 1 && items[0][0] === ''
    if (onlyService) {
      rows.push(buildDayClosureLineHtml(items[0][1]))
      continue
    }
    rows.push(buildDayClosureServiceHeadHtml(service))
    for (const [, item] of items) rows.push(buildDayClosureLineHtml(item, 'day-closure__opact'))
  }
  rows.push(buildDayClosureSumRowHtml(fr('Total opérations'), lines, 'day-closure__subtotal'))
  return rows.join('')
}

function buildDayClosureLineHtml(line: DayClosureServiceLine, rowClass = ''): string {
  const fr = line.label.trim()
  const ar = thermalAr(fr)
  const labelHtml = ar
    ? `<span class="day-closure__service-fr" dir="ltr">${escapeHtml(fr)}</span>
  <span class="day-closure__service-ar" dir="rtl" lang="ar">${escapeHtml(ar)}</span>`
    : `<span class="day-closure__service-fr" dir="ltr">${escapeHtml(fr)}</span>`
  return `<tr class="${rowClass}">
  <td class="col-service">${labelHtml}</td>
  <td class="col-qty" dir="ltr">${escapeHtml(String(line.qty))}</td>
  <td class="col-total" dir="ltr">${dayClosureAmountHtml(line.totalFcfa, formatFcfaCompact(line.totalFcfa))}</td>
</tr>`
}

function buildDayClosureSumRowHtml(
  label: string,
  lines: DayClosureServiceLine[],
  rowClass: string,
): string {
  const qty = lines.reduce((sum, line) => sum + line.qty, 0)
  const totalFcfa = lines.reduce((sum, line) => sum + line.totalFcfa, 0)
  return `<tr class="${rowClass}">
  <td class="col-service" dir="ltr">${escapeHtml(label)}</td>
  <td class="col-qty" dir="ltr">${qty}</td>
  <td class="col-total" dir="ltr">${dayClosureAmountHtml(totalFcfa, formatFcfaCompact(totalFcfa))}</td>
</tr>`
}

function buildDayClosureServiceRowsHtml(lines: DayClosureServiceLine[]): string {
  if (!lines.length) {
    return `<tr>
  <td class="col-service" colspan="3" dir="ltr">${escapeHtml(t('Aucune vente enregistrée'))}</td>
</tr>`
  }
  // Ticket pharmacie : pas de ligne de somme dans le tableau (déjà dans le pied).
  if (!lines.some((line) => line.group)) {
    return lines.map((line) => buildDayClosureLineHtml(line)).join('')
  }

  const operations = lines.filter((line) => line.group === 'operation')
  const others = lines.filter((line) => line.group !== 'operation')
  const fr = (key: string) => translateUiLocale(key, 'fr')
  return [
    ...others.map((line) => buildDayClosureLineHtml(line)),
    operations.length ? buildOperationSectionHtml(operations) : '',
    buildDayClosureSumRowHtml(fr('Total général'), lines, 'day-closure__grand-total'),
  ].join('')
}

export function buildDayClosureReceiptHtml(data: DayClosureReceiptData): string {
  const closed = parseReceiptDateTime(data.closedAt)
  const dateShort = formatDayClosureShortDate(data.businessDate)
  const dateShortTo = data.businessDateTo
    ? formatDayClosureShortDate(data.businessDateTo)
    : dateShort
  const dateFull = formatReceiptDateFr(new Date(`${data.businessDate}T12:00:00`))
  const username =
    (data.receptionistUsername || '').trim() ||
    (data.receptionistName || '').trim() ||
    '—'
  const serviceLines = (data.serviceLines ?? []).filter((line) => line.qty > 0 || line.totalFcfa > 0)
  const collectedFcfa = Math.max(0, Number(data.collectedFcfa) || 0)
  const reductionFcfa = Math.max(0, Number(data.reductionFcfa) || 0)
  const saleFcfa = Math.max(
    collectedFcfa,
    Number(data.saleFcfa) || collectedFcfa + reductionFcfa,
  )
  const fr = (key: string) => translateUiLocale(key, 'fr')
  const doctorShareFcfa =
    data.doctorShareFcfa == null ? null : Math.max(0, Math.round(Number(data.doctorShareFcfa) || 0))
  const clinicShareFcfa =
    data.clinicShareFcfa != null
      ? Math.max(0, Math.round(Number(data.clinicShareFcfa) || 0))
      : doctorShareFcfa == null
        ? null
        : Math.max(0, collectedFcfa - doctorShareFcfa)
  const doctorPercent =
    doctorShareFcfa != null && collectedFcfa > 0
      ? Math.round((doctorShareFcfa * 100) / collectedFcfa)
      : null
  const shareAmount = (share: number, percent: number | null) =>
    percent == null || share <= 0
      ? dayClosureAmountHtml(share)
      : dayClosureAmountHtml(share, `${formatDayClosureAmount(share)} (${percent} %)`)
  const shareBlock =
    doctorShareFcfa == null
      ? ''
      : `
    <p class="day-closure__totals-line day-closure__totals-line--share">
      <span>${escapeHtml(fr('Part des médecins'))} :</span>
      <strong>${shareAmount(doctorShareFcfa, doctorPercent)}</strong>
    </p>
    <p class="day-closure__totals-line">
      <span>${escapeHtml(fr('Part clinique'))} :</span>
      <strong>${shareAmount(clinicShareFcfa ?? 0, doctorPercent == null ? null : Math.max(0, 100 - doctorPercent))}</strong>
    </p>`
  const title = fr('Cumul vente du {from} au {to}')
    .replace('{from}', dateShort)
    .replace('{to}', dateShortTo)

  const totalsBlock = `
  <div class="day-closure__totals" dir="ltr">
    <p class="day-closure__totals-line day-closure__totals-line--sub">
      <span>${escapeHtml(username.toUpperCase())} - ${escapeHtml(fr('Sous-total Perçu'))}&nbsp;:</span>
      <strong>${dayClosureAmountHtml(collectedFcfa)}</strong>
    </p>
    <p class="day-closure__totals-line">
      <span>${escapeHtml(fr('Remise'))} :</span>
      <strong>${dayClosureAmountHtml(reductionFcfa)}</strong>
    </p>
    <p class="day-closure__totals-line">
      <span>${escapeHtml(fr('Vente'))} :</span>
      <strong>${dayClosureAmountHtml(saleFcfa)}</strong>
    </p>
    <p class="day-closure__totals-line">
      <span>${escapeHtml(fr('Total vente'))} :</span>
      <strong>${dayClosureAmountHtml(saleFcfa)}</strong>
    </p>
    <p class="day-closure__totals-line day-closure__totals-line--total">
      <span>${escapeHtml(fr('Total Perçu'))} :</span>
      <strong>${dayClosureAmountHtml(collectedFcfa)}</strong>
    </p>
    ${shareBlock}
  </div>`

  const footerLine = fr('Le {date} - {time} par {user}')
    .replace('{date}', closed.latinShortDate || dateFull)
    .replace('{time}', closed.latinTime)
    .replace('{user}', username)

  const filterHtml = (data.filterLines ?? [])
    .filter((line) => line.value.trim())
    .map(
      (line) =>
        `<p class="day-closure__period day-closure__filter" dir="ltr">${escapeHtml(`${fr(line.label)} : ${line.value.trim()}`)}</p>`,
    )
    .join('')

  return `
<div class="${thermalTicketRootClass('thermal-receipt--day-closure')}" dir="ltr">
  ${buildThermalClinicHeaderHtml({ name: 'CLINIQUE AL WATAN' })}
  <p class="day-closure__period" dir="ltr">${escapeHtml(title)}</p>
  ${data.shiftLabel ? `<p class="day-closure__period day-closure__shift" dir="ltr">${escapeHtml(fr(data.shiftLabel))}</p>` : ''}
  ${filterHtml}
  <hr class="thermal-receipt__rule" />

  <table class="thermal-receipt__items-table day-closure__table" dir="ltr">
    <thead>
      <tr>
        <th class="col-service">${escapeHtml(fr('Produits'))}</th>
        <th class="col-qty">${escapeHtml(fr('Qté'))}</th>
        <th class="col-total">${escapeHtml(fr('Total'))}</th>
      </tr>
    </thead>
    <tbody>
      ${buildDayClosureServiceRowsHtml(serviceLines)}
    </tbody>
  </table>

  <hr class="thermal-receipt__rule" />
  ${totalsBlock}

  <p class="day-closure__footer" dir="ltr">${escapeHtml(footerLine)}</p>
</div>`
}

export type PharmacyDayClosureTicketData = {
  businessDate: string
  periodTo?: string | null
  closedAt: string
  pharmacistName: string
  pharmacistUsername?: string | null
  salesCount: number
  returnsCount: number
  grossSalesFcfa: number
  catalogueSalesFcfa?: number
  discountFcfa?: number
  returnsFcfa: number
  netFcfa: number
  productLines?: DayClosureServiceLine[]
}

export function buildPharmacyDayClosureHtml(data: PharmacyDayClosureTicketData): string {
  const catalogueSalesFcfa = Math.max(
    0,
    Number(data.catalogueSalesFcfa) || Number(data.grossSalesFcfa) || 0,
  )
  const discountFcfa = Math.max(0, Number(data.discountFcfa) || 0)
  return buildDayClosureReceiptHtml({
    businessDate: data.businessDate,
    businessDateTo: data.periodTo || data.businessDate,
    closedAt: data.closedAt,
    receptionistName: data.pharmacistName,
    receptionistUsername: data.pharmacistUsername,
    collectedFcfa: data.netFcfa,
    expensesFcfa: 0,
    netFcfa: data.netFcfa,
    visitsToday: data.salesCount,
    registeredToday: data.returnsCount,
    saleFcfa: catalogueSalesFcfa,
    reductionFcfa: discountFcfa,
    serviceLines: data.productLines ?? [],
  })
}



export type LabExamInvoiceLine = {
  label: string
  amountFcfa: number
  kind?: ExamKindSlug
}

/**
 * Ticket / facture : une ligne par examen principal (Biochimie, NFS…),
 * sans détail des formulaires, montants additionnés.
 */
export function summarizeExamLinesByPanel(examLines: LabExamInvoiceLine[]): LabExamInvoiceLine[] {
  const order: string[] = []
  const map = new Map<string, LabExamInvoiceLine>()
  for (const line of examLines) {
    const base = extractBasePanelLabel(line.label).trim() || line.label.trim()
    if (!base) continue
    const kind = line.kind ?? 'examen'
    const key = `${kind}::${normalizeLabLabelKey(base)}`
    const existing = map.get(key)
    if (!existing) {
      map.set(key, { label: base, amountFcfa: Math.max(0, Number(line.amountFcfa) || 0), kind })
      order.push(key)
      continue
    }
    existing.amountFcfa += Math.max(0, Number(line.amountFcfa) || 0)
  }
  return order.map((key) => map.get(key)!)
}

/** Ticket : une ligne par section (si présente) ou nom complet d’examen, montants additionnés. */
export function summarizeExamLinesBySectionOrName(
  examLines: LabExamInvoiceLine[],
  /** Conservé pour compat ; les noms d’examens restent tels qu’enregistrés. */
  translateLabel: (name: string) => string = (name) => name,
): LabExamInvoiceLine[] {
  const order: string[] = []
  const map = new Map<string, LabExamInvoiceLine>()
  for (const line of examLines) {
    const name = primaryPrescribedSectionOrExamName(line.label)
    if (!name) continue
    const kind = line.kind ?? 'examen'
    const key = `${kind}::${normalizeLabLabelKey(name)}`
    const amount = Math.max(0, Number(line.amountFcfa) || 0)
    const existing = map.get(key)
    if (!existing) {
      map.set(key, { label: translateLabel(name), amountFcfa: amount, kind })
      order.push(key)
      continue
    }
    existing.amountFcfa += amount
  }
  return order.map((key) => map.get(key)!)
}

export type LabExamInvoiceData = {
  patientCode: string
  patientName: string
  prescribedBy: string
  examLines: LabExamInvoiceLine[]
  grossFcfa: number
  reductionFcfa: number
  totalFcfa: number
  /** Montant cumulé déjà encaissé (paiements par tranche). */
  paidFcfa?: number
  /** Montant de ce versement, s’il est distinct du cumul. */
  installmentFcfa?: number
  /** Solde restant après encaissement. */
  remainingFcfa?: number
  invoiceNumber?: string
  date: string
  status?: string
  docTitle?: string
  age?: number | null
  ageUnit?: PatientAgeUnit | null
  gender?: string | null
  phone?: string | null
  kindComment?: string
  processedBy?: string
}

function resolveLabExamDocTitle(data: LabExamInvoiceData) {
  const raw =
    data.docTitle ??
    resolveLabExamInvoiceDocTitle(
      data.examLines.map((line) => ({
        label: line.label,
        unitPriceFcfa: line.amountFcfa,
        kind: line.kind,
      })),
    )
  return t(raw)
}

/** Ticket thermique 80 mm (Xprinter) — encaissements examens réception */
export function buildLabExamThermalReceiptHtml(data: LabExamInvoiceData): string {
  const rtl = isPrintArabic()
  const { shortDate, timeShort } = parseReceiptDateTime(data.date, true)
  const hasReduction = data.reductionFcfa > 0
  const invoiceNo = (data.invoiceNumber ?? '').trim()
  const headerNumber = invoiceNo && invoiceNo !== '—' ? invoiceNo : (data.patientCode || '')
  const paidFcfa = Math.max(0, Number(data.paidFcfa) || 0)
  const remainingFcfa = Math.max(0, Number(data.remainingFcfa) || 0)
  const installmentFcfa = Math.max(0, Number(data.installmentFcfa) || 0)
  const hasPartialPayment =
    data.paidFcfa != null && (remainingFcfa > 0 || (paidFcfa > 0 && paidFcfa < data.totalFcfa))
  const showInstallment =
    installmentFcfa > 0 && (hasPartialPayment || installmentFcfa !== data.totalFcfa)
  const showCumulative = hasPartialPayment && (!showInstallment || paidFcfa !== installmentFcfa)
  const status = data.status ?? (hasPartialPayment ? 'Payé partiellement' : 'Payé')
  const totalLabel = hasPartialPayment
    ? t('Total dû')
    : status === 'Payé'
      ? t('Total')
      : t('À payer')
  const dateLabel = `${shortDate} ${timeShort}`

  const metaRows = [
    thermalLocaleMetaRow('Date', dateLabel),
    thermalLocaleMetaRow('Patient', data.patientName),
    ...(data.patientCode ? [thermalLocaleMetaRow('Matricule', data.patientCode)] : []),
    thermalLocaleMetaRow('Paiement', t(status)),
    ...(data.processedBy ? [thermalLocaleMetaRow('Par', data.processedBy)] : []),
  ].join('')

  const kindComment = data.kindComment?.trim()
  const kindCommentBlock = kindComment
    ? `<p class="thermal-receipt__note" dir="ltr">${escapeHtml(kindComment)}</p>`
    : ''

  const examRows = summarizeExamLinesBySectionOrName(data.examLines)
    .map((line) => thermalLocaleAmountRow(line.label, formatFcfaPrint(line.amountFcfa)))
    .join('')

  const totalsRows = [
    ...(hasReduction
      ? [
          thermalLocaleAmountRow(t('Sous-total'), formatFcfaPrint(data.grossFcfa)),
          thermalLocaleAmountRow(t('Réduction'), `- ${formatFcfaPrint(data.reductionFcfa)}`),
        ]
      : []),
    thermalLocaleAmountRow(totalLabel, formatFcfaPrint(data.totalFcfa), { total: true }),
    ...(showInstallment
      ? [thermalLocaleAmountRow(t('Ce versement'), formatFcfaPrint(installmentFcfa))]
      : []),
    ...(paidFcfa > 0 && (showCumulative || !hasPartialPayment)
      ? [thermalLocaleAmountRow(t('Encaissé'), formatFcfaPrint(paidFcfa))]
      : []),
    ...(hasPartialPayment
      ? [thermalLocaleAmountRow(t('Reste'), formatFcfaPrint(remainingFcfa))]
      : []),
  ].join('')

  const thanksKey =
    status === 'En attente de paiement' && shouldPrintPendingPaymentThanks('lab')
      ? PENDING_PAYMENT_STATUS_FR
      : EXTERNAL_TICKET_THANKS_KEY

  return `
<div class="${thermalTicketRootClass('thermal-receipt--exam')}"${thermalTicketDirAttrs()}>
  ${buildThermalTicketHeadHtml({ title: t('Reçu examens'), number: headerNumber || undefined, rtl })}
  <hr class="thermal-receipt__rule" />

  <div class="thermal-receipt__fields">
    ${metaRows}
  </div>

  <hr class="thermal-receipt__rule" />
  <div class="thermal-receipt__fields">
    ${examRows}
    ${totalsRows}
  </div>

  ${kindCommentBlock}

  <hr class="thermal-receipt__rule" />
  ${thermalThanksHtml(thanksKey)}
</div>`
}

function buildExternalExamItemRows(examLines: LabExamInvoiceLine[]): string {
  const rtl = isPrintArabic()
  // Noms d’examens : libellés catalogue, jamais traduits (même UI arabe).
  const summary = summarizeExamLinesBySectionOrName(examLines)
  if (!summary.length) return ''
  const kinds = new Set(summary.map((line) => line.kind ?? 'examen'))
  if (kinds.size <= 1) {
    return summary.map((line) => thermalLocaleAmountRow(line.label, formatFcfaPrint(line.amountFcfa))).join('')
  }
  const parts: string[] = []
  const sectionDir = rtl ? ' dir="rtl" lang="ar"' : ''
  for (const kind of EXAM_KIND_ORDER) {
    const lines = summary.filter((line) => (line.kind ?? 'examen') === kind)
    if (!lines.length) continue
    parts.push(
      `<div class="thermal-receipt__line thermal-receipt__line--section"${sectionDir}>${escapeHtml(t(EXAM_KIND_LABELS[kind]))}</div>`,
    )
    for (const line of lines) {
      parts.push(thermalLocaleAmountRow(line.label, formatFcfaPrint(line.amountFcfa)))
    }
  }
  return parts.join('')
}

/** Ticket thermique 80 mm — reçu patient externe (réception). Un ticket par service. */
export function buildExternalPatientThermalReceiptHtml(data: LabExamInvoiceData): string {
  const rtl = isPrintArabic()
  const { shortDate, timeShort } = parseReceiptDateTime(data.date, true)
  const hasReduction = data.reductionFcfa > 0
  const invoiceNo = (data.invoiceNumber ?? '').trim()
  const paidLabel = resolveExternalTicketPaidLabel(data.status)
  const dateLabel = `${shortDate} ${timeShort}`
  const doctorName =
    data.prescribedBy?.startsWith('Dr ') ? data.prescribedBy.trim() : ''
  const title = data.docTitle?.trim()
    ? `${t('Reçu')} — ${t(data.docTitle.trim())}`
    : t('Reçu examens')

  const metaRows = [
    thermalLocaleMetaRow('Date', dateLabel),
    thermalLocaleMetaRow('Patient', data.patientName),
    ...(doctorName ? [thermalLocaleMetaRow('Médecin', doctorName)] : []),
    ...(paidLabel ? [thermalLocaleMetaRow('Paiement', t(paidLabel))] : []),
    ...(invoiceNo && invoiceNo !== '—' ? [thermalLocaleMetaRow('Facture', invoiceNo)] : []),
  ].join('')

  const examRows = buildExternalExamItemRows(data.examLines)
  const totalsRows = [
    ...(hasReduction
      ? [
          thermalLocaleAmountRow(t('Sous-total'), formatFcfaPrint(data.grossFcfa)),
          thermalLocaleAmountRow(t('Réduction'), `- ${formatFcfaPrint(data.reductionFcfa)}`),
        ]
      : []),
    thermalLocaleAmountRow(t('Total'), formatFcfaPrint(data.totalFcfa), { total: true }),
  ].join('')

  const thanksKey = shouldPrintPendingPaymentThanks('external')
    ? PENDING_PAYMENT_STATUS_FR
    : EXTERNAL_TICKET_THANKS_KEY

  return `
<div class="${thermalTicketRootClass('thermal-receipt--external')}"${thermalTicketDirAttrs()}>
  ${buildThermalTicketHeadHtml({ title, number: data.patientCode || undefined, rtl })}
  <hr class="thermal-receipt__rule" />

  <div class="thermal-receipt__fields">
    ${metaRows}
  </div>

  <hr class="thermal-receipt__rule" />
  <div class="thermal-receipt__fields">
    ${examRows}
    ${totalsRows}
  </div>

  <hr class="thermal-receipt__rule" />
  ${thermalThanksHtml(thanksKey)}
</div>`
}

export function buildLabExamInvoiceHtml(data: LabExamInvoiceData): string {
  const examCount = data.examLines.length
  const density = labExamDensityClass(examCount)
  const { shortDate, timeShort } = parseReceiptDateTime(data.date, true)
  const genderLabel = formatGender(data.gender)
  const hasReduction = data.reductionFcfa > 0
  const invoiceNo = data.invoiceNumber ?? '—'
  const paidFcfa = Math.max(0, Number(data.paidFcfa) || 0)
  const remainingFcfa = Math.max(0, Number(data.remainingFcfa) || 0)
  const hasPartialPayment =
    data.paidFcfa != null && (remainingFcfa > 0 || (paidFcfa > 0 && paidFcfa < data.totalFcfa))
  const resolvedStatus = data.status ?? (hasPartialPayment ? 'Payé partiellement' : 'Payé')
  const status = translateStatus(resolvedStatus)
  const docTitle = resolveLabExamDocTitle(data)
  const totalLabel = hasPartialPayment
    ? t('Total dû')
    : resolvedStatus === 'Payé'
      ? t('Total payé')
      : t('Total à payer')
  const invoiceKinds = new Set(data.examLines.map((line) => line.kind ?? 'examen'))
  const singleKind = invoiceKinds.size === 1 ? [...invoiceKinds][0] : null
  const kindClass = singleKind ? ` receipt-invoice--kind-${singleKind}` : ''
  const docTitleClass = singleKind ? `receipt-invoice__doc-title--${singleKind}` : 'receipt-invoice__doc-title--mixed'
  const ageLabel = data.age != null ? patientAgeLabel(data.age, data.ageUnit) : null

  const leftFields = [
    receiptField('Patient', data.patientName),
    ...(ageLabel ? [receiptField('Âge', ageLabel)] : []),
    receiptField('Matricule', data.patientCode),
    ...(genderLabel ? [receiptField('Sexe', genderLabel)] : []),
    ...(data.phone ? [receiptField('Tél.', data.phone)] : []),
  ].join('')

  const rightFields = [
    receiptField('N° facture', invoiceNo),
    receiptField('Statut', status),
    receiptField('Prescrit par', data.prescribedBy),
    ...(data.processedBy ? [receiptField('Encaissé par', data.processedBy)] : []),
  ].join('')

  const datetimeLine = [
    `${t('Date')} ${shortDate}`,
    `${t('Heure')} ${timeShort}`,
  ]
    .map((part) => `<span>${escapeHtml(part)}</span>`)
    .join('')

  const examRows = buildGroupedExamInvoiceRows(data.examLines)

  const reductionRow = hasReduction
    ? `<div class="receipt-invoice__line receipt-invoice__line--summary receipt-invoice__line--discount">
        <span>${escapeHtml(t('Réduction'))}</span>
        <strong>- ${formatFcfaPrint(data.reductionFcfa)}</strong>
      </div>`
    : ''

  const partialTotals = hasPartialPayment
    ? `<div class="receipt-invoice__total-bar receipt-invoice__total-bar--sub">
        <span>${escapeHtml(t('Encaissé'))}</span>
        <strong>${formatFcfaPrint(paidFcfa)}</strong>
      </div>
      <div class="receipt-invoice__total-bar">
        <span>${escapeHtml(t('Reste à payer'))}</span>
        <strong>${formatFcfaPrint(remainingFcfa)}</strong>
      </div>`
    : ''

  const kindComment = data.kindComment?.trim()
  const kindCommentBlock = kindComment
    ? `<div class="receipt-invoice__kind-comment"><strong>${escapeHtml(t('Commentaire médecin'))}</strong>${escapeHtml(kindComment)}</div>`
    : ''

  return `
<div class="receipt-invoice receipt-invoice--exam-a5 ${density}${kindClass}">
  <header class="receipt-invoice__head">
    <div class="receipt-invoice__head-top">
      <img src="${printImgSrc(CLINIC.logo)}" alt="${escapeHtml(CLINIC.nameFr)}" class="receipt-invoice__logo" />
      <div class="receipt-invoice__titles">
        <p class="receipt-invoice__clinic-ar" dir="rtl" lang="ar">${escapeHtml(CLINIC.nameAr)}</p>
        <p class="receipt-invoice__clinic-name">${escapeHtml(CLINIC.nameFr.toUpperCase())}</p>
      </div>
    </div>
    <div class="receipt-invoice__brand">
      <div class="receipt-invoice__contact-box">
        <p class="receipt-invoice__contact">${escapeHtml(CLINIC.fullAddress)}</p>
        <p class="receipt-invoice__contact">${escapeHtml(CLINIC.phones)}</p>
        <p class="receipt-invoice__contact">${escapeHtml(t('Email :'))} ${escapeHtml(CLINIC.email)}</p>
        ${clinicTaxLine() ? `<p class="receipt-invoice__contact">${escapeHtml(clinicTaxLine())}</p>` : ''}
        ${CLINIC.printFooter ? `<p class="receipt-invoice__contact">${escapeHtml(CLINIC.printFooter)}</p>` : ''}
      </div>
    </div>
  </header>

  <hr class="receipt-invoice__dash" />

  <div class="receipt-invoice__meta">
    <div class="receipt-invoice__meta-grid">
      <div>${leftFields}</div>
      <div>${rightFields}</div>
    </div>
  </div>

  <h2 class="receipt-invoice__doc-title ${docTitleClass}">${escapeHtml(docTitle)}</h2>
  <div class="receipt-invoice__inline receipt-invoice__inline--under-title">${datetimeLine}</div>

  <div class="receipt-invoice__lines">
    <div class="receipt-invoice__line receipt-invoice__line--head">
      <span>${escapeHtml(t('Examen'))}</span>
      <strong>${escapeHtml(t('Montant'))}</strong>
    </div>
    ${examRows}
    ${reductionRow}
  </div>

  <div class="receipt-invoice__total-bar${hasPartialPayment ? ' receipt-invoice__total-bar--sub' : ''}">
    <span>${escapeHtml(totalLabel)}</span>
    <strong>${formatFcfaPrint(data.totalFcfa)}</strong>
  </div>
  ${partialTotals}

  ${kindCommentBlock}

  <p class="receipt-invoice__thanks">${escapeHtml(t('Merci de votre confiance'))}</p>
</div>`
}

export function buildClinicPrintHeader(
  docTitle?: string,
  options?: { dualLogo?: boolean },
): string {
  const title = docTitle ? `<p class="doc-title">${escapeHtml(t(docTitle))}</p>` : ''
  const rightLogo = options?.dualLogo
    ? `<img src="${printImgSrc(CLINIC.logo)}" alt="" class="clinic-logo clinic-logo--right" aria-hidden="true" />`
    : ''
  return `
  <div class="clinic-header${options?.dualLogo ? ' clinic-header--dual-logo' : ''}">
    <img src="${printImgSrc(CLINIC.logo)}" alt="${escapeHtml(CLINIC.nameFr)}" class="clinic-logo" />
    ${rightLogo}
    <div class="clinic-info">
      <h1>${CLINIC.nameFr}</h1>
      <p class="clinic-ar" dir="rtl" lang="ar">${CLINIC.nameAr}</p>
      <p class="clinic-contact">${CLINIC.fullAddress}</p>
      <p class="clinic-contact">${CLINIC.phoneLabel}</p>
      <p class="clinic-contact">${escapeHtml(t('Email :'))} ${CLINIC.email}</p>
      ${clinicTaxLine() ? `<p class="clinic-contact">${escapeHtml(clinicTaxLine())}</p>` : ''}
      ${CLINIC.printFooter ? `<p class="clinic-contact">${escapeHtml(CLINIC.printFooter)}</p>` : ''}
      ${title}
    </div>
  </div>`
}

export type OpenPrintOptions = {
  autoPrint?: boolean
  pageSize?: 'A5' | 'A4' | '80mm'
  /** Rapport tabulaire A4 : marges, en-tête répété, numéros de page. */
  tableReport?: boolean
  /** Force LTR même si la session est en arabe (ex. feuilles de résultats labo). */
  forceLtr?: boolean
  /** Ticket court (pharmacie) : hauteur page serrée après le contenu. */
  thermalTight?: boolean
  /**
   * Fenêtre déjà ouverte pendant le clic utilisateur (avant un await API).
   * Sans cela, Chrome/Edge --app bloquent souvent print() après une requête réseau.
   */
  targetWindow?: Window | null
}

/** Fenêtre d’impression réservée pendant le geste clic (avant await). */
let reservedPrintWindow: Window | null = null

function printWindowFeatures(pageSize?: OpenPrintOptions['pageSize']): string {
  if (pageSize === 'A5') return 'width=520,height=740'
  if (pageSize === 'A4') return 'width=850,height=1100'
  if (pageSize === '80mm') return 'width=320,height=520'
  return 'width=820,height=900'
}

/**
 * À appeler synchrone au début du clic (avant tout await).
 * Ouvre une fenêtre blanche pour que print() reste autorisé après l’API.
 */
export function hasReservedPrintWindow() {
  return Boolean(reservedPrintWindow && !reservedPrintWindow.closed)
}

/** Réserve une fenêtre si aucune n’est déjà ouverte (réimpression synchrone au clic). */
export function ensurePrintWindow(pageSize: OpenPrintOptions['pageSize'] = '80mm'): boolean {
  if (hasReservedPrintWindow()) return true
  return reservePrintWindow(pageSize)
}

export function reservePrintWindow(pageSize: OpenPrintOptions['pageSize'] = '80mm'): boolean {
  cancelPrintWindow()
  if (typeof window === 'undefined') return false
  const win = window.open('', '_blank', printWindowFeatures(pageSize))
  if (!win) {
    reservedPrintWindow = null
    return false
  }
  try {
    win.document.open()
    win.document.write(
      '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Impression…</title></head>' +
        '<body style="font-family:system-ui,sans-serif;padding:1.25rem;color:#334155">' +
        '<p style="margin:0">Préparation du ticket…</p></body></html>',
    )
    win.document.close()
  } catch {
    /* ignore */
  }
  reservedPrintWindow = win
  return true
}

/** Annule une réserve si l’enregistrement échoue ou qu’il n’y a rien à imprimer. */
export function cancelPrintWindow() {
  const win = reservedPrintWindow
  reservedPrintWindow = null
  if (!win || win.closed) return
  try {
    win.close()
  } catch {
    /* ignore */
  }
}

function takeReservedPrintWindow(): Window | null {
  const win = reservedPrintWindow
  reservedPrintWindow = null
  if (!win || win.closed) return null
  return win
}

/** Hauteur page thermique (mm) — toujours portrait (> 80 mm de largeur). */
function measureThermalPageHeightMm(doc: Document, tight = false): number {
  const pages = Array.from(doc.querySelectorAll('.print-invoice-page')) as HTMLElement[]
  const receipts = Array.from(doc.querySelectorAll('.thermal-receipt')) as HTMLElement[]
  const targets = pages.length > 1 ? pages : receipts.length ? receipts : []
  let px = 0

  if (targets.length) {
    // Plusieurs reçus (page-break) : taille = le plus grand ticket, pas la somme.
    let maxPx = 0
    let sumPx = 0
    for (const target of targets) {
      const probe = target.cloneNode(true) as HTMLElement
      probe.style.cssText =
        'position:absolute;left:-10000px;top:0;width:80mm;max-width:80mm;height:auto;min-height:0;margin:0;padding:0;visibility:hidden;pointer-events:none;'
      doc.body.appendChild(probe)
      const h = Math.ceil(Math.max(probe.scrollHeight, probe.offsetHeight, 1))
      probe.remove()
      maxPx = Math.max(maxPx, h)
      sumPx += h
    }
    px = pages.length > 1 || receipts.length > 1 ? maxPx : sumPx
  } else {
    for (const child of Array.from(doc.body.children)) {
      const el = child as HTMLElement
      if (!el?.offsetHeight || el.classList?.contains('thermal-receipt__cut')) continue
      px += Math.ceil(el.offsetHeight)
    }
  }

  // CSS px → mm (+ marge coupe)
  let mm = Math.ceil((px * 25.4) / 96) + (tight ? 2 : 8)
  // Portrait obligatoire : si hauteur ≤ largeur, Chrome part en paysage et le rouleau se vide
  mm = Math.max(mm, tight ? 81 : 92)
  // Plafond anti-A4 (~297 mm)
  mm = Math.min(mm, 170)
  return mm
}

function applyThermalPageSize(doc: Document, heightMm: number, tight = false) {
  doc.querySelectorAll('style[data-thermal-fit]').forEach((el) => el.remove())
  const style = doc.createElement('style')
  style.setAttribute('data-thermal-fit', '1')
  style.textContent = `
@page {
  size: 80mm ${heightMm}mm;
  margin: 0;
}
@page print-thermal {
  size: 80mm ${heightMm}mm;
  margin: 0;
}
@media print {
  @page {
    size: 80mm ${heightMm}mm;
    margin: 0 !important;
  }
  html, body {
    width: 80mm !important;
    max-width: 80mm !important;
    height: auto !important;
    min-height: 0 !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: hidden !important;
  }
  body.print-thermal {
    width: 80mm !important;
    max-width: 80mm !important;
    height: auto !important;
    min-height: 0 !important;
    padding: 0.5mm 1.5mm 2mm !important;
    margin: 0 !important;
  }
  body.print-thermal .thermal-receipt__cut {
    display: none !important;
    height: 0 !important;
  }
  ${
    tight
      ? `
  body.print-thermal {
    padding: 0.5mm 1.5mm 0 !important;
  }
  body.print-thermal .thermal-receipt--pharmacy .thermal-receipt__thanks,
  body.print-thermal .thermal-receipt--reception .thermal-receipt__thanks,
  body.print-thermal .thermal-receipt--exam .thermal-receipt__thanks,
  body.print-thermal .thermal-receipt--external .thermal-receipt__thanks,
  body.print-thermal .thermal-receipt--hospitalization .thermal-receipt__thanks {
    margin: 3px 0 0 !important;
    padding: 0 !important;
  }`
      : ''
  }
}`
  doc.head.appendChild(style)
  // Reflow pour que @page soit pris en compte avant print()
  void doc.body.offsetHeight
}

function isMsEdgeBrowser() {
  return typeof navigator !== 'undefined' && /Edg\//.test(navigator.userAgent)
}

/** Attendre logo / polices : sinon Edge reste sur « Chargement de l’aperçu… ». */
function whenDocumentReadyForPrint(doc: Document, done: () => void, timeoutMs = 2500) {
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    done()
  }

  let imagesStarted = false
  const waitImages = () => {
    if (imagesStarted) return
    imagesStarted = true
    const imgs = Array.from(doc.images)
    if (!imgs.length) {
      finish()
      return
    }
    let pending = imgs.length
    const one = () => {
      pending -= 1
      if (pending <= 0) finish()
    }
    for (const img of imgs) {
      if (img.complete) {
        one()
        continue
      }
      img.addEventListener('load', one, { once: true })
      img.addEventListener('error', one, { once: true })
    }
    window.setTimeout(finish, timeoutMs)
  }

  const fonts = doc.fonts
  if (fonts?.ready) {
    void fonts.ready.then(waitImages).catch(waitImages)
    window.setTimeout(waitImages, timeoutMs)
  } else {
    waitImages()
  }
}

function triggerWindowPrint(printWindow: Window) {
  const kick = () => {
    try {
      printWindow.focus()
      printWindow.print()
    } catch {
      /* ignore */
    }
  }
  try {
    // print() depuis l’opener fige Edge (caisse pharmacie). Lancer dans la popup.
    printWindow.setTimeout(kick, 0)
  } catch {
    kick()
  }
}

function printHtmlInHiddenFrame(
  html: string,
  onBeforePrint?: (doc: Document) => void,
  frameOpts?: { widthPx?: number; heightPx?: number; delayMs?: number },
): boolean {
  // Dimensions réelles hors écran : iframe 0×0 → print() souvent ignoré sous Edge/Chrome --app
  const widthPx = frameOpts?.widthPx ?? 800
  const heightPx = frameOpts?.heightPx ?? 1200
  const delayMs = frameOpts?.delayMs ?? 250

  const iframe = document.createElement('iframe')
  iframe.setAttribute('aria-hidden', 'true')
  iframe.setAttribute('title', 'print')
  // Visible (presque transparent) dans le viewport : hors écran / opacity:0 → print() ignoré
  // sous Edge/Chrome en mode --app sur plusieurs postes clients.
  iframe.style.cssText =
    `position:fixed;right:0;bottom:0;width:${widthPx}px;height:${Math.min(heightPx, 640)}px;` +
    'border:0;opacity:0.02;z-index:2147483646;pointer-events:none;background:#fff;'
  document.body.appendChild(iframe)

  const frameWin = iframe.contentWindow
  if (!frameWin) {
    iframe.remove()
    return false
  }

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    try {
      iframe.remove()
    } catch {
      /* ignore */
    }
  }

  let printed = false
  const doPrint = () => {
    const doc = iframe.contentDocument
    const win = iframe.contentWindow
    if (printed || !doc || !win) {
      if (!printed) cleanup()
      return
    }
    printed = true
    try {
      onBeforePrint?.(doc)
    } catch {
      /* ignore */
    }
    try {
      win.focus()
      win.addEventListener('afterprint', cleanup, { once: true })
      win.print()
    } catch {
      cleanup()
      return
    }
    window.setTimeout(cleanup, 60_000)
  }

  const startWhenReady = () => {
    const doc = iframe.contentDocument
    if (!doc) {
      cleanup()
      return
    }
    whenDocumentReadyForPrint(doc, () => window.setTimeout(doPrint, delayMs))
  }

  iframe.addEventListener('load', startWhenReady, { once: true })
  try {
    iframe.srcdoc = html
  } catch {
    const frameDoc = iframe.contentDocument
    if (!frameDoc) {
      cleanup()
      return false
    }
    frameDoc.open()
    frameDoc.write(html)
    frameDoc.close()
    window.setTimeout(startWhenReady, delayMs)
  }
  return true
}

/**
 * Remplit une popup same-origin sans document.write.
 * Sur Edge, document.write du ticket (gros CSS) après une fenêtre réservée
 * bloque le renderer : le bouton caisse reste en chargement.
 */
function writeHtmlSameOrigin(win: Window, html: string): boolean {
  try {
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    const dest = win.document
    const srcHtml = parsed.documentElement
    dest.documentElement.setAttribute('lang', srcHtml.getAttribute('lang') || 'fr')
    dest.documentElement.setAttribute('dir', srcHtml.getAttribute('dir') || 'ltr')
    dest.head.replaceChildren(
      ...Array.from(parsed.head.childNodes).map((node) => dest.importNode(node, true)),
    )
    dest.body.replaceChildren(
      ...Array.from(parsed.body.childNodes).map((node) => dest.importNode(node, true)),
    )
    dest.body.className = parsed.body.className
    dest.title = parsed.title || dest.title
    return true
  } catch {
    try {
      win.document.open()
      win.document.write(html)
      win.document.close()
      return true
    } catch {
      return false
    }
  }
}

function printHtmlInNewWindow(
  html: string,
  windowSize: string,
  onBeforePrint?: (doc: Document) => void,
  existingWindow?: Window | null,
): boolean {
  const printWindow = existingWindow && !existingWindow.closed
    ? existingWindow
    : window.open('', '_blank', windowSize)
  if (!printWindow) return false
  // Pas de blob: — l’aperçu Edge reste souvent sur « Chargement… » avec blob + @page 80 mm.
  if (!writeHtmlSameOrigin(printWindow, html)) {
    try {
      printWindow.close()
    } catch {
      /* ignore */
    }
    return false
  }

  let printed = false
  const startPrint = () => {
    if (printed) return
    printed = true
    try {
      onBeforePrint?.(printWindow.document)
    } catch {
      /* ignore */
    }
    triggerWindowPrint(printWindow)
  }

  whenDocumentReadyForPrint(printWindow.document, () => {
    if (isMsEdgeBrowser()) {
      window.requestAnimationFrame(() => window.requestAnimationFrame(startPrint))
      return
    }
    startPrint()
  })
  return true
}

/** Page HTML complète (styles d'impression compris) d'un document ou ticket. */
export function buildPrintDocumentHtml(bodyHtml: string, options: OpenPrintOptions = {}): string {
  const isA5 = options.pageSize === 'A5'
  const isTableReport = Boolean(options.tableReport)
  const isA4 = options.pageSize === 'A4' && !isTableReport
  const isThermal = options.pageSize === '80mm'
  const locale = getAppLocale()
  // Thermique : layout LTR (FR gauche · valeur centre · AR droite), chiffres non inversés.
  const isRtl = isThermal ? false : !options.forceLtr && locale === 'ar'
  const lang = isThermal
    ? 'fr'
    : options.forceLtr
      ? 'fr'
      : locale === 'ar'
        ? 'ar'
        : locale === 'en'
          ? 'en'
          : 'fr'
  const dir = isRtl ? 'rtl' : 'ltr'
  const bodyClassParts = [
    isA5 ? 'print-a5' : '',
    isA4 ? 'print-a4' : '',
    isTableReport ? 'print-a4-report' : '',
    isThermal ? 'print-thermal' : '',
    isRtl ? 'print-rtl' : '',
    options.forceLtr && !isThermal ? 'print-ltr-forced' : '',
  ].filter(Boolean)
  const bodyClass = bodyClassParts.length ? ` class="${bodyClassParts.join(' ')}"` : ''

  const printTitle = '\u200b'
  const thermalOverrides = isThermal
    ? `
  /* Toujours portrait (110 > 80). "auto" ou hauteur < 80 mm → paysage + trop de papier. */
  @page { size: 80mm 110mm; margin: 0; }
  @media print {
    @page { size: 80mm 110mm; margin: 0 !important; }
    html {
      width: 80mm !important;
      max-width: 80mm !important;
      height: auto !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
    }
    html, body {
      height: auto !important;
      min-height: 0 !important;
      overflow: hidden !important;
    }
    body.print-thermal {
      width: 80mm !important;
      max-width: 80mm !important;
      height: auto !important;
      min-height: 0 !important;
      padding: 0.5mm 1.5mm 2mm !important;
      margin: 0 !important;
    }
  }`
    : isTableReport
      ? ''
      : `
  @media print {
    @page { margin: 0 !important; }
  }`

  const contentHtml = isThermal
    ? `${bodyHtml}<div class="thermal-receipt__cut" aria-hidden="true"></div>`
    : bodyHtml

  const html = `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}"><head><meta charset="UTF-8"><base href="${escapeHtml(printDocumentBaseHref())}"><title>${printTitle}</title>
<style>${CLINIC_PRINT_STYLES}
  body.print-rtl { direction: rtl; }
  body.print-rtl th, body.print-rtl td { text-align: right; }
  /* Thermique : FR gauche · valeur centre · AR droite (direction LTR du document) */
  body.print-thermal {
    direction: ltr;
    text-align: left;
  }
  body.print-thermal .thermal-receipt__name-ar {
    direction: rtl;
    text-align: right;
    unicode-bidi: isolate;
  }
  body.print-thermal .thermal-receipt__value,
  body.print-thermal [dir="ltr"].thermal-receipt__value {
    direction: ltr !important;
    unicode-bidi: isolate;
    text-align: center;
  }
  /* A4/A5 en arabe (non thermique) : valeurs collées à gauche après le libellé */
  body.print-rtl:not(.print-thermal) .row strong,
  body.print-rtl:not(.print-thermal) .receipt-invoice__line strong,
  body.print-rtl:not(.print-thermal) .receipt-invoice__field { text-align: left; }
  body.print-rtl:not(.print-thermal) .receipt-invoice__label { margin-left: 0.35rem; margin-right: 0; }
  body.print-ltr-forced {
    direction: ltr !important;
    text-align: left;
  }
  /* Garder le nom arabe de la clinique en RTL sans inverser tout le document */
  body.print-ltr-forced .clinic-ar,
  body.print-ltr-forced [lang="ar"][dir="rtl"] {
    direction: rtl !important;
    unicode-bidi: isolate;
  }
  ${thermalOverrides}
</style></head><body${bodyClass}>
${contentHtml}
</body></html>`
  return html
}

export function openPrintDocument(
  _title: string,
  bodyHtml: string,
  autoPrintOrOptions: boolean | OpenPrintOptions = true,
): boolean {
  const options: OpenPrintOptions =
    typeof autoPrintOrOptions === 'boolean'
      ? { autoPrint: autoPrintOrOptions }
      : { autoPrint: true, ...autoPrintOrOptions }

  const isThermal = options.pageSize === '80mm'
  const html = buildPrintDocumentHtml(bodyHtml, options)

  const runThermalFit = (doc: Document) => {
    const tight = Boolean(options.thermalTight)
    try {
      applyThermalPageSize(doc, measureThermalPageHeightMm(doc, tight), tight)
    } catch {
      try {
        applyThermalPageSize(doc, tight ? 81 : 110, tight)
      } catch {
        /* ignore */
      }
    }
  }

  const autoPrint = options.autoPrint !== false
  const windowSize = printWindowFeatures(options.pageSize)
  // Edge : ne pas muter @page juste avant print() (aperçu bloqué). Le CSS a déjà 80×110 mm.
  const beforePrint = isThermal && !isMsEdgeBrowser() ? runThermalFit : undefined
  const preparedWindow =
    (options.targetWindow && !options.targetWindow.closed ? options.targetWindow : null)
    ?? takeReservedPrintWindow()

  if (autoPrint && typeof document !== 'undefined') {
    // Priorité : fenêtre réservée au clic (fiable après await API sur postes clients).
    if (preparedWindow) {
      return printHtmlInNewWindow(html, windowSize, beforePrint, preparedWindow)
    }

    // Thermique / Edge : l’iframe quasi invisible clignote et print() est souvent ignoré
    // (mode cabinet --app). Ouvrir une vraie fenêtre d’impression.
    if (isThermal || isMsEdgeBrowser()) {
      return printHtmlInNewWindow(html, windowSize, beforePrint)
    }

    const printed = printHtmlInHiddenFrame(html, beforePrint, { delayMs: 300 })
    if (!printed) {
      return printHtmlInNewWindow(html, windowSize, beforePrint)
    }
    return true
  }

  const printWindow =
    preparedWindow ?? window.open('', '_blank', windowSize)
  if (!printWindow) return false
  printWindow.document.write(html)
  printWindow.document.close()
  if (isThermal) {
    printWindow.onload = () => runThermalFit(printWindow.document)
  }
  return true
}

/* ------------------------------------------------------------------ */
/* Facture unique d'un parcours patient (A4)                           */
/* ------------------------------------------------------------------ */

export type JourneyInvoiceLine = {
  label: string
  detail?: string | null
  quantity: number
  unitPriceFcfa: number
  amountFcfa: number
}

export type JourneyInvoiceSection = {
  key: string
  title: string
  invoiceNumbers: string[]
  lines: JourneyInvoiceLine[]
  grossFcfa: number
  reductionFcfa: number
  netFcfa: number
  paidFcfa: number
}

export type JourneyInvoiceData = {
  reference: string
  date: string
  patient: {
    code: string
    firstName: string
    lastName: string
    phone?: string | null
    gender?: string | null
    age?: number | null
    ageUnit?: PatientAgeUnit | null
    address?: string | null
  }
  doctor?: string | null
  service?: string | null
  cashiers: string[]
  sections: JourneyInvoiceSection[]
  grossFcfa: number
  reductionFcfa: number
  totalFcfa: number
  paidFcfa: number
  remainingFcfa: number
}

const JOURNEY_INVOICE_STYLES = `
<style>
  .journey-invoice { font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; padding: 10mm 12mm; font-size: 12px; }
  .journey-invoice h2.journey-invoice__title { text-align: center; font-size: 18px; letter-spacing: .08em; margin: 8px 0 2px; }
  .journey-invoice__ref { text-align: center; color: #475569; margin: 0 0 10px; }
  .journey-invoice__meta { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 24px; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 12px; margin-bottom: 12px; }
  .journey-invoice__meta div { display: flex; gap: 6px; }
  .journey-invoice__meta span { color: #64748b; min-width: 92px; }
  .journey-invoice table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
  .journey-invoice th, .journey-invoice td { border-bottom: 1px solid #e2e8f0; padding: 4px 6px; text-align: start; vertical-align: top; }
  .journey-invoice th { background: #f1f5f9; font-size: 11px; text-transform: uppercase; color: #334155; }
  .journey-invoice td.num, .journey-invoice th.num { text-align: end; white-space: nowrap; }
  .journey-invoice tr.journey-invoice__section td { background: #e0f2f1; font-weight: 700; color: #0f766e; border-top: 1px solid #99c9c4; }
  .journey-invoice tr.journey-invoice__section small { font-weight: 400; color: #475569; margin-inline-start: 6px; }
  .journey-invoice tr.journey-invoice__sub td { font-style: italic; color: #475569; }
  .journey-invoice tr.journey-invoice__subtotal td { font-weight: 600; }
  .journey-invoice .journey-invoice__detail { display: block; color: #64748b; font-size: 10.5px; }
  .journey-invoice__totals { margin-inline-start: auto; width: 55%; border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px 12px; }
  .journey-invoice__totals div { display: flex; justify-content: space-between; padding: 3px 0; }
  .journey-invoice__totals .is-grand { border-top: 2px solid #0f172a; margin-top: 4px; padding-top: 6px; font-size: 14px; font-weight: 800; }
  .journey-invoice__totals .is-due { color: #b91c1c; font-weight: 700; }
  .journey-invoice__foot { display: flex; justify-content: space-between; margin-top: 28px; color: #475569; }
  .journey-invoice__sign { width: 40%; border-top: 1px dashed #94a3b8; padding-top: 4px; text-align: center; }
  .journey-invoice__thanks { text-align: center; margin-top: 18px; font-style: italic; color: #475569; }
  @media print { .journey-invoice tr { page-break-inside: avoid; } }
</style>`

export function buildJourneyInvoiceHtml(data: JourneyInvoiceData): string {
  const { shortDate, timeShort } = parseReceiptDateTime(data.date)
  const p = data.patient
  const ageLabel = p.age != null ? patientAgeLabel(p.age, p.ageUnit ?? null) : null
  const gender = formatGender(p.gender)
  const field = (label: string, value?: string | null) =>
    value ? `<div><span>${escapeHtml(t(label))}</span><strong>${escapeHtml(value)}</strong></div>` : ''

  const leftMeta = [
    field('Patient', `${p.firstName} ${p.lastName}`.trim()),
    field('Matricule', p.code),
    field('Âge', ageLabel),
    field('Sexe', gender),
    field('Tél.', p.phone),
    field('Adresse', p.address),
  ].join('')
  const rightMeta = [
    field('N° facture', data.reference),
    field('Date', `${shortDate} ${timeShort}`.trim()),
    field('Médecin', data.doctor),
    field('Service', data.service),
    field('Encaissé par', data.cashiers.join(', ')),
  ].join('')

  const rows = data.sections
    .map((section) => {
      const refs = section.invoiceNumbers.length
        ? `<small>${escapeHtml(section.invoiceNumbers.join(', '))}</small>`
        : ''
      const lines = section.lines
        .map(
          (line) => `<tr>
        <td>${escapeHtml(t(line.label))}${line.detail ? `<span class="journey-invoice__detail">${escapeHtml(line.detail)}</span>` : ''}</td>
        <td class="num">${line.quantity}</td>
        <td class="num">${formatFcfaPrint(line.unitPriceFcfa)}</td>
        <td class="num">${formatFcfaPrint(line.amountFcfa)}</td>
      </tr>`,
        )
        .join('')
      const reduction =
        section.reductionFcfa > 0
          ? `<tr class="journey-invoice__sub"><td colspan="3">${escapeHtml(t('Réduction'))}</td><td class="num">- ${formatFcfaPrint(section.reductionFcfa)}</td></tr>`
          : ''
      return `<tr class="journey-invoice__section"><td colspan="4">${escapeHtml(t(section.title))}${refs}</td></tr>
      ${lines}${reduction}
      <tr class="journey-invoice__subtotal"><td colspan="3">${escapeHtml(t('Sous-total'))} — ${escapeHtml(t(section.title))}</td><td class="num">${formatFcfaPrint(section.netFcfa)}</td></tr>`
    })
    .join('')

  const totals = [
    `<div><span>${escapeHtml(t('Montant brut'))}</span><strong>${formatFcfaPrint(data.grossFcfa)}</strong></div>`,
    data.reductionFcfa > 0
      ? `<div><span>${escapeHtml(t('Réductions'))}</span><strong>- ${formatFcfaPrint(data.reductionFcfa)}</strong></div>`
      : '',
    `<div class="is-grand"><span>${escapeHtml(t('Total facture'))}</span><strong>${formatFcfaPrint(data.totalFcfa)}</strong></div>`,
    `<div><span>${escapeHtml(t('Montant payé'))}</span><strong>${formatFcfaPrint(data.paidFcfa)}</strong></div>`,
    data.remainingFcfa > 0
      ? `<div class="is-due"><span>${escapeHtml(t('Reste à payer'))}</span><strong>${formatFcfaPrint(data.remainingFcfa)}</strong></div>`
      : '',
  ].join('')

  return `${JOURNEY_INVOICE_STYLES}
<div class="journey-invoice">
  ${buildClinicPrintHeader()}
  <h2 class="journey-invoice__title">${escapeHtml(t('FACTURE'))}</h2>
  <p class="journey-invoice__ref">${escapeHtml(t('Parcours patient'))} · ${escapeHtml(data.reference)}</p>
  <div class="journey-invoice__meta"><div style="display:block">${leftMeta}</div><div style="display:block">${rightMeta}</div></div>
  <table>
    <thead><tr>
      <th>${escapeHtml(t('Désignation'))}</th>
      <th class="num">${escapeHtml(t('Qté'))}</th>
      <th class="num">${escapeHtml(t('Prix unitaire'))}</th>
      <th class="num">${escapeHtml(t('Montant'))}</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="journey-invoice__totals">${totals}</div>
  <div class="journey-invoice__foot">
    <div class="journey-invoice__sign">${escapeHtml(t('Signature du patient'))}</div>
    <div class="journey-invoice__sign">${escapeHtml(t('Cachet et signature de la caisse'))}</div>
  </div>
  <p class="journey-invoice__thanks">${escapeHtml(t('Merci de votre confiance'))}</p>
</div>`
}
