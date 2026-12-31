/**
 * Tests d'intégration des flux et des exports, de bout en bout via l'API,
 * sur une base « alwatan_test » recréée vide et remplie avec nos propres données.
 *
 *   npm run test:integration          (depuis backend/)
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, describe, it } from "node:test";
import {
  ApiClient,
  backendRoot,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
  todayIso,
} from "./harness.js";
import { FEES, TEST_PASSWORD, insertFixtures, type Fixtures } from "./fixtures.js";

let fx: Fixtures;
let testUrl = "";
// Client Prisma ouvert sur la base de test, pour vérifier ce que l'API a écrit.
let db: typeof import("../../src/lib/db.js")["prisma"];

const api = {
  admin: new ApiClient("admin"),
  gest: new ApiClient("gestionnaire"),
  recep: new ApiClient("réception"),
  compta: new ApiClient("comptable"),
  pharma: new ApiClient("pharmacien"),
  doctor: new ApiClient("médecin"),
};

const today = todayIso();
const ids: Record<string, string> = {};

before(async () => {
  testUrl = await resetTestDatabase();
  process.env.ALWATAN_TEST_DATABASE_URL = testUrl;
  // Les clôtures du jour doivent être à valider, quelle que soit la date de mise en route.
  process.env.ALWATAN_TEST_CASH_VALIDATION_START = "2026-12-29";
  fx = await insertFixtures();
  db = (await import("../../src/lib/db.js")).prisma;
  await startTestServer(testUrl);
  await api.admin.login("admin_test", TEST_PASSWORD);
  await api.gest.login("gest_test", TEST_PASSWORD);
  await api.recep.login("recep_test", TEST_PASSWORD);
  await api.compta.login("compta_test", TEST_PASSWORD);
  await api.pharma.login("pharma_test", TEST_PASSWORD);
  await api.doctor.login("dr_gyn", TEST_PASSWORD);
});

after(async () => {
  stopTestServer();
  await db?.$disconnect();
});

const patient = (firstName: string, extra: Record<string, unknown> = {}) => ({
  firstName,
  lastName: "Testeur",
  age: 30,
  ageUnit: "YEARS",
  phone: "66000000",
  gender: "F",
  ...extra,
});

async function consultationInvoice(patientId: string) {
  return db.invoice.findFirst({ where: { patientId, type: "CONSULTATION" } });
}

describe("Patient personnel — enregistrement et réduction", () => {
  it("refuse l'enregistrement par la réception", async () => {
    const res = await api.recep.post("/patients/register-consultation", {
      ...patient("Refuse", { category: "PERSONNEL", recommendedByName: "Collègue" }),
      service: "Gynécologie",
      doctorId: fx.users.drGyn.id,
    });
    assert.equal(res.status, 403, JSON.stringify(res.data));
  });

  it("enregistre par le gestionnaire avec 20 % de réduction sur la consultation", async () => {
    const res = await api.gest.post("/patients/register-consultation", {
      ...patient("Staff", { category: "PERSONNEL", recommendedByName: "Collègue" }),
      service: "Gynécologie",
      doctorId: fx.users.drGyn.id,
    });
    assert.ok(res.status < 300, JSON.stringify(res.data));
    ids.staff = res.data.patient.id;
    const invoice = await consultationInvoice(ids.staff);
    assert.equal(invoice?.amountFcfa, FEES.gynConsultation * 0.8);
    assert.equal(invoice?.status, "PAID");
  });

  it("ne laisse que l'admin ou le gestionnaire changer le %", async () => {
    const refused = await api.recep.patch(`/patients/${ids.staff}/discount`, { discountPercent: 50 });
    assert.equal(refused.status, 403);
    const ok = await api.admin.patch(`/patients/${ids.staff}/discount`, { discountPercent: 30 });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.discountPercent, 30);
  });
});

describe("Patient standard et cumul des enregistrements (export)", () => {
  it("refuse une réduction de consultation saisie par la réception", async () => {
    const res = await api.recep.post("/patients/register-consultation", {
      ...patient("Reduction"),
      service: "Gynécologie",
      doctorId: fx.users.drGyn.id,
      reductionFcfa: Math.round(FEES.gynConsultation * 0.1),
    });
    assert.equal(res.status, 403, JSON.stringify(res.data));
  });

  it("facture la consultation au tarif plein", async () => {
    const res = await api.recep.post("/patients/register-consultation", {
      ...patient("Standard"),
      service: "Gynécologie",
      doctorId: fx.users.drGyn.id,
    });
    assert.ok(res.status < 300, JSON.stringify(res.data));
    const invoice = await consultationInvoice(res.data.patient.id);
    assert.equal(invoice?.amountFcfa, FEES.gynConsultation);
  });

  it("affiche le médecin et sa part sur chaque ligne du cumul", async () => {
    const res = await api.gest.get(`/patients/registration-summary?from=${today}&to=${today}`);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const lines: any[] = res.data.lines;
    const gyn = lines.find((line) => line.group === "consultation" && /gyn/i.test(line.service));
    assert.ok(gyn, `ligne Gynécologie absente : ${JSON.stringify(lines)}`);
    const expectedAmount = FEES.gynConsultation + FEES.gynConsultation * 0.8;
    assert.equal(gyn.amountFcfa, expectedAmount);
    assert.equal(gyn.doctorShareFcfa, expectedAmount * (FEES.consultationQuotaPercent / 100));
    assert.deepEqual(gyn.doctorNames, ["dr_gyn Test"]);
    for (const line of lines) {
      if (line.doctorShareFcfa > 0) assert.ok(line.doctorNames.length > 0, `${line.service} sans médecin`);
      assert.equal(line.doctorShareFcfa + line.clinicShareFcfa, line.amountFcfa, line.service);
      if (line.doctorShares.length) {
        const sum = line.doctorShares.reduce((total: number, e: any) => total + e.shareFcfa, 0);
        assert.equal(sum, line.doctorShareFcfa, line.service);
      }
    }
  });
});

describe("Opération — anesthésiste obligatoire", () => {
  const operation = (firstName: string, serviceId: string, doctorId: string, extra: Record<string, unknown> = {}) => ({
    ...patient(firstName),
    examsByKind: { operation: [`Intervention ${firstName}`] },
    operationAmountFcfa: 200_000,
    amountFcfa: 200_000,
    operationSurgeonPercent: FEES.surgeryQuotaPercent,
    operationServiceId: serviceId,
    doctorId,
    deferCollection: true,
    ...extra,
  });

  it("refuse une chirurgie générale sans anesthésiste", async () => {
    const res = await api.recep.post(
      "/visits/external-lab-order",
      operation("SansAnest", fx.services.surgery.id, fx.users.drSurgery.id),
    );
    assert.equal(res.status, 400);
    assert.match(String(res.data.error), /anesthésiste/i);
  });

  it("accepte l'ophtalmologie sans anesthésiste", async () => {
    const res = await api.recep.post(
      "/visits/external-lab-order",
      operation("Ophta", fx.services.ophta.id, fx.users.drOphta.id),
    );
    assert.ok(res.status < 300, JSON.stringify(res.data));
  });

  it("enregistre l'anesthésiste et son % quand il est fourni", async () => {
    const res = await api.recep.post(
      "/visits/external-lab-order",
      operation("AvecAnest", fx.services.surgery.id, fx.users.drSurgery.id, {
        operationAssistant: {
          anesthesiologistId: fx.users.anesthetist.id,
          anesthesiologistPercent: FEES.anesthetistPercent,
        },
      }),
    );
    assert.ok(res.status < 300, JSON.stringify(res.data));
    const surgery = await db.surgeryCase.findFirst({
      where: { visit: { patient: { firstName: "AvecAnest" } } },
      include: { interventionType: true },
    });
    assert.ok(surgery, "dossier d'opération créé");
    const percent = surgery.anesthesiologistPercent ?? surgery.interventionType.anesthesiologistPercent;
    assert.equal(percent, FEES.anesthetistPercent);
  });
});

describe("Examens — réduction personnel à l'encaissement", () => {
  it("encaisse l'examen avec la réduction de la fiche (30 %)", async () => {
    // Patient personnel sans visite en cours (un dossier en consultation refuse un examen externe).
    const staffExam = await db.patient.create({
      data: {
        code: "PERS-EXAM",
        firstName: "StaffExam",
        lastName: "Testeur",
        category: "PERSONNEL",
        discountPercent: 30,
      },
    });
    ids.staffExam = staffExam.id;
    const order = await api.gest.post("/visits/external-lab-order", {
      patientId: ids.staffExam,
      examsByKind: { examen: [fx.exam.label] },
      doctorId: fx.users.drGyn.id,
      deferCollection: true,
    });
    assert.ok(order.status < 300, JSON.stringify(order.data));
    const consultation = await db.consultation.findFirst({
      where: { visit: { patientId: ids.staffExam }, clinicalNotes: { contains: fx.exam.label } },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(consultation, "prescription créée");
    const pay = await api.compta.post("/comptabilite", {
      action: "pay_lab_exams",
      consultationId: consultation.id,
      kinds: ["examen"],
    });
    assert.ok(pay.status < 300, JSON.stringify(pay.data));
    const invoice = await db.invoice.findFirst({
      where: { patientId: ids.staffExam, type: "LAB_EXAM", billingExamKind: "examen" },
    });
    assert.equal(invoice?.amountFcfa, FEES.examPrice * 0.7);
  });
});

describe("Patient externe — modification des examens et prix", () => {
  const A = "Examen modif A";
  const B = "Examen modif B";
  let count = 0;

  before(async () => {
    await db.examCatalogItem.create({ data: { kind: "EXAMEN", code: "MOD-A", label: A, priceFcfa: 8_000 } });
    // B désactivé (ex. formulaire de résultats incomplet) : il garde son tarif, pas le repli à 3 000.
    await db.examCatalogItem.create({ data: { kind: "EXAMEN", code: "MOD-B", label: B, priceFcfa: 2_000, active: false } });
  });

  async function externalOrder(defer: boolean) {
    count += 1;
    const firstName = `Modif${count}`;
    const phone = `6700000${count}`;
    const res = await api.gest.post("/visits/external-lab-order", {
      ...patient(firstName, { phone }),
      doctorId: fx.users.drGyn.id,
      examsByKind: { examen: [A] },
      ...(defer ? { deferCollection: true } : {}),
    });
    assert.ok(res.status < 300, JSON.stringify(res.data));
    const consultation = await db.consultation.findFirstOrThrow({ where: { visit: { patient: { firstName } } } });
    return { firstName, phone, consultationId: consultation.id, visitId: consultation.visitId };
  }

  const paidTotal = async (visitId: string) =>
    (await db.invoice.findMany({ where: { visitId, status: { not: "CANCELLED" } } }))
      .reduce((sum, invoice) => sum + invoice.paidAmountFcfa, 0);

  const cases = [
    { name: "gestionnaire ajoute un examen (payé)", defer: false, by: "gest", exams: [A, B], paidAfterEdit: 10_000, total: 10_000 },
    { name: "gestionnaire remplace l'examen (payé)", defer: false, by: "gest", exams: [B], paidAfterEdit: 2_000, total: 2_000 },
    { name: "médecin ajoute un examen (payé)", defer: false, by: "doctor", exams: [A, B], paidAfterEdit: 8_000, total: 10_000 },
    { name: "médecin remplace l'examen (payé)", defer: false, by: "doctor", exams: [B], paidAfterEdit: 0, total: 2_000 },
    { name: "gestionnaire ajoute un examen (non encaissé)", defer: true, by: "gest", exams: [A, B], paidAfterEdit: 0, total: 10_000 },
    { name: "gestionnaire remplace l'examen (non encaissé)", defer: true, by: "gest", exams: [B], paidAfterEdit: 0, total: 2_000 },
    { name: "médecin ajoute un examen (non encaissé)", defer: true, by: "doctor", exams: [A, B], paidAfterEdit: 0, total: 10_000 },
    { name: "médecin remplace l'examen (non encaissé)", defer: true, by: "doctor", exams: [B], paidAfterEdit: 0, total: 2_000 },
  ] as const;

  for (const c of cases) {
    it(`${c.name} : montant à jour, ni oublié ni encaissé deux fois`, async () => {
      const order = await externalOrder(c.defer);
      assert.equal(await paidTotal(order.visitId), c.defer ? 0 : 8_000);

      const edit =
        c.by === "gest"
          ? await api.gest.patch(`/visits/external-queue/${order.consultationId}`, {
              ...patient(order.firstName, { phone: order.phone }),
              doctorId: fx.users.drGyn.id,
              examsByKind: { examen: [...c.exams] },
            })
          : await api.doctor.post("/consultations/prescribe-exams", {
              visitId: order.visitId,
              examsByKind: { examen: [...c.exams] },
            });
      assert.ok(edit.status < 300, JSON.stringify(edit.data));
      assert.equal(await paidTotal(order.visitId), c.paidAfterEdit, "encaissé juste après la modification");

      const list = await api.gest.get("/visits/external-queue");
      const row = (list.data as any[]).find((item) => item.id === order.consultationId);
      assert.equal(row?.netFcfa, c.total, "total affiché dans la liste des patients externes");

      const pay = await api.compta.post("/comptabilite", {
        action: "pay_lab_exams",
        consultationId: order.consultationId,
        kinds: ["examen"],
      });
      assert.equal(pay.status, c.paidAfterEdit < c.total ? 200 : 409, JSON.stringify(pay.data));
      assert.equal(await paidTotal(order.visitId), c.total, "total encaissé au final");
    });
  }
});

describe("Dépenses et cartes du tableau de bord", () => {
  const kpis = async () =>
    (await api.admin.get(`/dashboard/admin?from=${today}&to=${today}`)).data.financialKpis;

  it("ajoute une sortie et une entrée du jour aux cartes, puis retire la sortie supprimée", async () => {
    const before = await kpis();
    const out = await api.compta.post("/cash-desk/expenses", {
      businessDate: today,
      amountFcfa: 7_000,
      label: "Sortie test",
      flow: "SORTIE",
    });
    assert.equal(out.status, 201, JSON.stringify(out.data));
    const entry = await api.compta.post("/cash-desk/expenses", {
      businessDate: today,
      amountFcfa: 3_000,
      label: "Entrée test",
      flow: "ENTREE",
    });
    assert.equal(entry.status, 201, JSON.stringify(entry.data));

    const mid = await kpis();
    assert.equal(mid.expensesMonthFcfa, before.expensesMonthFcfa + 7_000);
    assert.equal(mid.entriesMonthFcfa, before.entriesMonthFcfa + 3_000);

    const del = await api.admin.delete(`/admin/expenses/${out.data.id}`);
    assert.equal(del.status, 204);
    const afterDelete = await kpis();
    assert.equal(afterDelete.expensesMonthFcfa, before.expensesMonthFcfa);
  });
});

describe("Pharmacie — achat par facture et vente", () => {
  it("refuse l'achat par facture au pharmacien (non activé par défaut)", async () => {
    const res = await api.pharma.post("/pharmacie/purchases", {
      supplierId: fx.supplier.id,
      invoiceNumber: "FT-REFUS",
      businessDate: today,
      lines: [{ productId: fx.product.id, quantity: 1, purchasePriceFcfa: 600, unitPriceFcfa: FEES.productSalePrice }],
    });
    assert.equal(res.status, 403);
  });

  it("refuse une ligne de facture sans prix de vente", async () => {
    const res = await api.gest.post("/pharmacie/purchases", {
      supplierId: fx.supplier.id,
      invoiceNumber: "FT-SANS-PRIX",
      businessDate: today,
      lines: [{ productId: fx.product.id, quantity: 1, purchasePriceFcfa: 600 }],
    });
    assert.equal(res.status, 400);
    assert.match(String(res.data.error), /prix de vente/i);
  });

  it("entre le stock et sort le total de la caisse du gestionnaire", async () => {
    const res = await api.gest.post("/pharmacie/purchases", {
      supplierId: fx.supplier.id,
      invoiceNumber: "FT-001",
      businessDate: today,
      lines: [
        {
          productId: fx.product.id,
          quantity: 10,
          purchasePriceFcfa: FEES.productPurchasePrice,
          unitPriceFcfa: FEES.productSalePrice,
        },
      ],
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.totalFcfa, 10 * FEES.productPurchasePrice);
    const product = await db.product.findUnique({ where: { id: fx.product.id } });
    assert.equal(product?.quantity, 60);
    const expense = await db.clinicExpense.findUnique({ where: { id: res.data.expenseId } });
    assert.equal(expense?.flow, "SORTIE");
    assert.equal(expense?.paidById, fx.users.gestionnaire.id);
  });

  it("enregistre la facture en dépense détaillée, déduite du solde de la clinique", async () => {
    const kpis = async () =>
      (await api.admin.get(`/dashboard/admin?from=${today}&to=${today}`)).data.financialKpis;
    const before = await kpis();
    const res = await api.gest.post("/pharmacie/purchases", {
      supplierId: fx.supplier.id,
      invoiceNumber: "FT-DEPENSE",
      businessDate: today,
      lines: [
        { productId: fx.product.id, quantity: 4, purchasePriceFcfa: FEES.productPurchasePrice, unitPriceFcfa: FEES.productSalePrice },
        { newProduct: { name: "Ibuprofene Test", dosage: "400 mg" }, quantity: 2, purchasePriceFcfa: 900, unitPriceFcfa: 1_500 },
      ],
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    const amount = 4 * FEES.productPurchasePrice + 2 * 900;
    assert.equal(res.data.totalFcfa, amount);

    const after = await kpis();
    assert.equal(after.expensesMonthFcfa, before.expensesMonthFcfa + amount);
    // Achat de stock : pas déduit du bénéfice net, seul le coût des produits vendus l'est.
    assert.equal(after.netMonthFcfa, before.netMonthFcfa);

    const expectedLines = [
      ["Paracetamol Test", 4, FEES.productPurchasePrice, 4 * FEES.productPurchasePrice],
      ["Ibuprofene Test 400 mg", 2, 900, 1_800],
    ];
    type Line = { productName: string; quantity: number; unitCostFcfa: number; totalFcfa: number };
    const linesOf = (row: { purchase?: { lines: Line[] } | null } | undefined) =>
      row?.purchase?.lines.map((l) => [l.productName, l.quantity, l.unitCostFcfa, l.totalFcfa]);

    const adminList = await api.admin.get("/admin/expenses");
    assert.deepEqual(linesOf(adminList.data.find((row: { id: string }) => row.id === res.data.expenseId)), expectedLines);
    const gestList = await api.gest.get("/gestionnaire/expenses");
    assert.deepEqual(linesOf(gestList.data.find((row: { id: string }) => row.id === res.data.expenseId)), expectedLines);
    const desk = await api.gest.get(`/cash-desk/expenses?from=${today}&to=${today}`);
    assert.equal(desk.status, 200, JSON.stringify(desk.data));
    assert.deepEqual(linesOf(desk.data.rows.find((row: { id: string }) => row.id === res.data.expenseId)), expectedLines);
  });

  it("compte les boîtes en sachets et met à jour les prix d'un produit existant", async () => {
    const sachetProduct = await db.product.create({
      data: {
        name: "Amoxicilline Sachet Test",
        sku: "TEST-AMOX-SACHET",
        quantity: 15,
        unitPriceFcfa: 2_000,
        purchasePriceFcfa: 1_200,
        sellBySachet: true,
        sachetsPerBox: 10,
        sachetPriceFcfa: 250,
        supplierId: fx.supplier.id,
      },
    });
    const res = await api.gest.post("/pharmacie/purchases", {
      supplierId: fx.supplier.id,
      invoiceNumber: "FT-SACHET",
      businessDate: today,
      lines: [{ productId: sachetProduct.id, quantity: 3, purchasePriceFcfa: 1_500, unitPriceFcfa: 2_500 }],
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.totalFcfa, 3 * 1_500);

    const product = await db.product.findUnique({ where: { id: sachetProduct.id } });
    assert.equal(product?.quantity, 15 + 3 * 10);
    assert.equal(product?.purchasePriceFcfa, 1_500);
    assert.equal(product?.unitPriceFcfa, 2_500);
    const movement = await db.stockMovement.findFirst({
      where: { productId: sachetProduct.id, reference: "FACT-FT-SACHET" },
    });
    assert.equal(movement?.quantity, 30);
    assert.equal(movement?.unitCostFcfa, 150);
    assert.equal(movement?.stockAfter, 45);

    const report = await api.gest.get(`/pharmacie/purchases/report?from=${today}&to=${today}`);
    assert.equal(report.status, 200, JSON.stringify(report.data));
    const invoice = report.data.invoices.find((row: { invoiceNumber: string }) => row.invoiceNumber === "FT-SACHET");
    assert.equal(invoice?.amountFcfa, 4_500);
    assert.deepEqual(
      invoice?.lines.map((line: { quantity: number; unitCostFcfa: number; totalFcfa: number }) => [
        line.quantity,
        line.unitCostFcfa,
        line.totalFcfa,
      ]),
      [[3, 1_500, 4_500]],
    );

    // Une boîte vendue retire bien 10 sachets du stock entré par la facture.
    const sale = await api.pharma.post("/pharmacie", {
      items: [{ productId: sachetProduct.id, quantity: 1 }],
    });
    assert.ok(sale.status < 300, JSON.stringify(sale.data));
    const afterSale = await db.product.findUnique({ where: { id: sachetProduct.id } });
    assert.equal(afterSale?.quantity, 35);
  });

  it("refuse une vente à un patient clinique sans ordonnance", async () => {
    const res = await api.pharma.post("/pharmacie", {
      patientId: ids.staff,
      items: [{ productId: fx.product.id, quantity: 2 }],
    });
    assert.equal(res.status, 400, JSON.stringify(res.data));
  });

  it("réserve la réduction à l'administrateur", async () => {
    const res = await api.pharma.post("/pharmacie", {
      reductionFcfa: 100,
      items: [{ productId: fx.product.id, quantity: 2 }],
    });
    assert.equal(res.status, 403, JSON.stringify(res.data));
  });
});

describe("Salaires — avances déduites et historique", () => {
  async function payrollRow(employeeId: string) {
    const res = await api.admin.get("/admin/payroll");
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return (res.data.rows as any[]).find((row) => row.employee.id === employeeId);
  }

  it("liste tous les employés ayant un salaire", async () => {
    const row = await payrollRow(fx.employees.salaried.id);
    assert.ok(row, "employé salarié dans la paie");
    assert.equal(row.grossFcfa, FEES.salary);
    assert.ok(await payrollRow(fx.employees.bigAdvanceEmployee.id));
  });

  it("déduit les avances, plafonnées au salaire, à la validation", async () => {
    // Une avance se retient sur la paie du mois suivant sa prise : on les date du mois précédent.
    const now = new Date();
    const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 15);
    const lastMonthDate = `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, "0")}-15`;
    for (const [employeeId, amountFcfa] of [
      [fx.employees.salaried.id, 30_000],
      [fx.employees.bigAdvanceEmployee.id, 150_000],
    ] as const) {
      const res = await api.admin.post("/admin/salary-advances", {
        employeeId,
        amountFcfa,
        businessDate: lastMonthDate,
      });
      assert.equal(res.status, 201, JSON.stringify(res.data));
    }
    // Avance prise ce mois-ci : elle attend la paie du mois prochain.
    const thisMonth = await api.admin.post("/admin/salary-advances", {
      employeeId: fx.employees.salaried.id,
      amountFcfa: 10_000,
      businessDate: today,
    });
    assert.equal(thisMonth.status, 201, JSON.stringify(thisMonth.data));

    const small = await payrollRow(fx.employees.salaried.id);
    assert.equal(small.pendingAdvancesFcfa, 30_000);
    assert.equal(small.netFcfa, 70_000);
    const big = await payrollRow(fx.employees.bigAdvanceEmployee.id);
    assert.equal(big.pendingAdvancesFcfa, FEES.salary);
    assert.equal(big.netFcfa, 0);

    for (const row of [small, big]) {
      const res = await api.admin.post(`/admin/payroll/${row.id}/pay`);
      assert.equal(res.status, 200, JSON.stringify(res.data));
    }
    const remaining = await db.salaryAdvance.findFirst({
      where: { employeeId: fx.employees.bigAdvanceEmployee.id },
    });
    assert.equal(remaining?.remainingFcfa, 50_000);
    assert.equal(remaining?.status, "PENDING");
    const nextMonthAdvance = await db.salaryAdvance.findFirst({
      where: { employeeId: fx.employees.salaried.id, amountFcfa: 10_000 },
    });
    assert.equal(nextMonthAdvance?.remainingFcfa, 10_000, "avance du mois non retenue");
    assert.equal(nextMonthAdvance?.status, "PENDING");
  });

  it("retrouve les paies validées dans l'historique filtré par date", async () => {
    const res = await api.admin.get(`/admin/payroll/history?from=${today}&to=${today}`);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const byEmployee = new Map((res.data.rows as any[]).map((row) => [row.employee.id, row]));
    assert.equal(byEmployee.get(fx.employees.salaried.id)?.netFcfa, 70_000);
    assert.equal(byEmployee.get(fx.employees.bigAdvanceEmployee.id)?.advanceDeductionFcfa, FEES.salary);
  });
});

describe("Journal d'audit des actions utilisateurs", () => {
  it("enregistre connexions et écritures, consultable par l'admin uniquement", async () => {
    const res = await api.admin.get(`/audit-logs?from=${today}&to=${today}&pageSize=500`);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const items = res.data.items as any[];
    assert.ok(items.some((row) => row.action === "LOGIN"), "connexion non journalisée");
    const purchase = items.find((row) => row.path === "/api/pharmacie/purchases" && row.status === 201);
    assert.ok(purchase, "facture fournisseur non journalisée");
    assert.equal(purchase.action, "CREATE");
    assert.equal(purchase.moduleLabel, "Pharmacie");
    assert.ok(purchase.userName && purchase.userName !== "Système / inconnu");

    // Lisible par un non-informaticien : phrase, noms à la place des identifiants, montants en FCFA.
    const invoice = items.find(
      (row) => row.path === "/api/pharmacie/purchases" && row.details?.invoiceNumber === "FT-DEPENSE",
    );
    assert.ok(invoice, "facture FT-DEPENSE non journalisée");
    assert.equal(invoice.summary, "Ajout de produits par facture fournisseur");
    assert.equal(invoice.resultLabel, "Réussi");
    const fields = Object.fromEntries(invoice.readable.fields.map((f: any) => [f.label, f.value]));
    assert.equal(fields["Fournisseur"], "Fournisseur Test");
    assert.equal(fields["N° de facture"], "FT-DEPENSE");
    const [group] = invoice.readable.groups;
    assert.equal(group.label, "Produits (2)");
    assert.equal(group.columns[0], "Produit");
    assert.deepEqual(group.rows.map((row: string[]) => row[0]), [
      "Paracetamol Test",
      "Ibuprofene Test 400 mg (nouveau produit)",
    ]);
    const priceColumn = group.columns.indexOf("Prix d'achat");
    assert.equal(group.rows[1][priceColumn], "900 FCFA");
    assert.ok(!JSON.stringify(invoice.readable).match(/c[a-z0-9]{20,}/), "identifiant brut affiché");

    const refused = items.find((row) => row.path === "/api/pharmacie/purchases" && row.status === 403);
    assert.equal(refused?.resultLabel, "Échec — l'utilisateur n'a pas le droit de faire cette action");
    assert.ok(
      !items.some((row) => JSON.stringify(row.details ?? "").includes("password\":\"") &&
        !JSON.stringify(row.details).includes("\"***\"")),
      "mot de passe recopié dans le journal",
    );

    const denied = await api.gest.get("/audit-logs");
    assert.equal(denied.status, 403);
  });
});

describe("Corbeille des suppressions", () => {
  it("garde le patient supprimé avec ses éléments liés, puis le restaure", async () => {
    const created = await api.gest.post("/patients/register-consultation", {
      ...patient("Corbeille"),
      service: "Gynécologie",
      doctorId: fx.users.drGyn.id,
    });
    assert.ok(created.status < 300, JSON.stringify(created.data));
    const patientId = created.data.patient.id as string;
    const visitsBefore = await db.visit.count({ where: { patientId } });
    const invoicesBefore = await db.invoice.count({ where: { patientId } });
    assert.ok(visitsBefore > 0 && invoicesBefore > 0);

    const del = await api.admin.delete(`/patients/${patientId}`);
    assert.ok(del.status < 300, JSON.stringify(del.data));
    assert.equal(await db.patient.count({ where: { id: patientId } }), 0);

    const list = await api.admin.get(`/trash?from=${today}&to=${today}`);
    assert.equal(list.status, 200, JSON.stringify(list.data));
    const entry = list.data.items.find((row: any) => row.title.startsWith("Corbeille Testeur"));
    assert.ok(entry, JSON.stringify(list.data.items));
    assert.equal(entry.summary, "Suppression d'un patient");
    assert.equal(entry.tableLabel, "Patient");
    assert.ok(entry.relatedCount >= visitsBefore + invoicesBefore, `éléments liés : ${entry.relatedCount}`);
    assert.equal(entry.actorName, `${fx.users.admin.firstName} ${fx.users.admin.lastName}`.trim());
    assert.equal(entry.restoredAt, null);

    // Le journal d'audit pointe vers ce lot de la corbeille.
    const audit = await api.admin.get(`/audit-logs?from=${today}&to=${today}&action=DELETE&pageSize=500`);
    const auditRow = audit.data.items.find((row: any) => row.path === `/api/patients/${patientId}`);
    assert.equal(auditRow?.trashBatchId, entry.batchId);

    const detail = await api.admin.get(`/trash/${entry.batchId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.items[0].isMain, true);
    assert.equal(detail.data.items[0].tableLabel, "Patient");
    assert.ok(detail.data.items[0].readable.fields.some((f: any) => f.label === "Prénom" && f.value === "Corbeille"));

    const restored = await api.admin.post(`/trash/${entry.batchId}/restore`);
    assert.equal(restored.status, 200, JSON.stringify(restored.data));
    assert.equal(await db.patient.count({ where: { id: patientId } }), 1);
    assert.equal(await db.visit.count({ where: { patientId } }), visitsBefore);
    assert.equal(await db.invoice.count({ where: { patientId } }), invoicesBefore);

    const again = await api.admin.post(`/trash/${entry.batchId}/restore`);
    assert.equal(again.status, 409);
    const after = await api.admin.get(`/trash/${entry.batchId}`);
    assert.ok(after.data.restoredAt);

    assert.equal((await api.gest.get("/trash")).status, 403);
  });
});

describe("Caisse — clôtures et décaissement", () => {
  const openClosure = async (id: string) => {
    const res = await api.gest.get("/gestionnaire/day-closures?status=pending");
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data.closures.find((row: any) => row.id === id);
  };

  const soldeCaisse = async () =>
    (await api.gest.get("/gestionnaire/day-closures")).data.receptionCashFcfa as number;

  it("compte l'argent reçu après la clôture et fige la somme saisie", async () => {
    const closed = await api.recep.post("/cash-desk/day-closure", {});
    assert.equal(closed.status, 201, JSON.stringify(closed.data));
    const id = closed.data.closure.id;
    const before = await openClosure(id);
    assert.equal((await api.recep.get("/gestionnaire/day-closures")).status, 403);

    const late = await api.recep.post("/patients/register-consultation", {
      ...patient("Tardif"),
      service: "Gynécologie",
      doctorId: fx.users.drGyn.id,
    });
    assert.ok(late.status < 300, JSON.stringify(late.data));
    const after = await openClosure(id);
    assert.equal(after.collectedFcfa, before.collectedFcfa + FEES.gynConsultation);

    const url = `/gestionnaire/day-closures/${id}/validate`;
    const body = {
      source: "reception",
      expectedCashFcfa: after.expectedCashFcfa,
      physicalCashFcfa: after.expectedCashFcfa + 500,
    };
    assert.equal((await api.gest.post(url, { ...body, physicalCashFcfa: undefined })).status, 400);
    assert.equal((await api.gest.post(url, { ...body, expectedCashFcfa: 1 })).status, 409);

    const soldeAvant = await soldeCaisse();
    // Double clic : une validation passe, l'autre est refusée.
    const results = await Promise.all([api.gest.post(url, body), api.gest.post(url, body)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await api.gest.post(url, { ...body, physicalCashFcfa: 1 })).status, 409);

    // Le versement reste dans le solde : seul l'écart (+500) le change.
    assert.equal(await soldeCaisse(), soldeAvant + 500);
    // Une dépense du même jour saisie ensuite sort du solde.
    const lateExpense = await db.clinicExpense.create({
      data: {
        businessDate: new Date(`${today}T00:00:00.000Z`),
        amountFcfa: 300,
        label: "Dépense tardive",
        paidById: fx.users.reception.id,
        recordedById: fx.users.reception.id,
      },
    });
    const lateInvoice = await db.invoice.create({
      data: {
        invoiceNumber: "TARDIVE-1",
        patientId: late.data.patient.id,
        type: "CONSULTATION",
        status: "PAID",
        amountFcfa: 1_000,
        paidAmountFcfa: 1_000,
        issuedById: fx.users.reception.id,
        paidAt: new Date(),
      },
    });
    assert.equal(await soldeCaisse(), soldeAvant + 500 + 1_000 - 300);
    const { runWithAppDataDeleteUnlock } = await import("../../src/lib/db-delete-guard.js");
    await runWithAppDataDeleteUnlock("script", async () => {
      await db.clinicExpense.deleteMany({ where: { id: lateExpense.id } });
      await db.invoice.deleteMany({ where: { id: lateInvoice.id } });
    });

    const saved = await db.receptionDayClosure.findUniqueOrThrow({ where: { id } });
    assert.equal(saved.physicalCashFcfa, body.physicalCashFcfa);
    assert.equal(saved.expectedCashFcfa, body.expectedCashFcfa);
    const settlement = await db.receptionCashSettlement.findUniqueOrThrow({
      where: { id: saved.settlementId! },
    });
    assert.equal(settlement.disbursementFcfa, body.physicalCashFcfa);
    assert.equal((await api.gest.get(`/gestionnaire/cash/history/${settlement.id}`)).status, 200);

    // Le montant réel se corrige plusieurs fois ; une page périmée est refusée.
    const attendu = body.expectedCashFcfa;
    const fix = (currentCashFcfa: number, physicalCashFcfa: number) =>
      api.gest.post(url, { ...body, currentCashFcfa, physicalCashFcfa });
    assert.equal((await fix(attendu + 500, attendu - 200)).status, 200);
    assert.equal((await fix(attendu + 500, 1)).status, 409);
    assert.equal(await soldeCaisse(), soldeAvant - 200);
    assert.equal((await fix(attendu - 200, attendu + 100)).status, 200);
    assert.equal(await soldeCaisse(), soldeAvant + 100);
    const corrected = await db.receptionCashSettlement.findUniqueOrThrow({
      where: { id: settlement.id },
    });
    assert.equal(corrected.disbursementFcfa, attendu + 100);
    assert.equal(corrected.varianceFcfa, corrected.disbursementFcfa - corrected.systemTotalFcfa);
    const after2 = await db.receptionDayClosure.findUniqueOrThrow({ where: { id } });
    assert.deepEqual(after2.validatedAt, saved.validatedAt);
    const traces = await db.auditLog.count({
      where: { entityId: id, action: "DAY_CLOSURE_CASH_CORRECTED" },
    });
    assert.equal(traces, 2);
    assert.equal((await api.recep.post(url, { ...body, currentCashFcfa: 1 })).status, 403);
  });

  it("laisse les anciennes journées dans le solde sans les faire valider", async () => {
    const oldDay = new Date("2026-12-28T00:00:00.000Z");
    const cashier = fx.users.reception;
    const doctor = await db.user.findUniqueOrThrow({ where: { id: fx.users.drGyn.id } });
    const receptionCash = async () =>
      (await api.gest.get("/gestionnaire/dashboard")).data.kpis.receptionCashFcfa;

    // Ancienne recette jamais décaissée, comme avant la mise en route.
    const model = await db.invoice.findFirstOrThrow({
      where: { issuedById: cashier.id, type: "CONSULTATION", status: "PAID" },
    });
    const oldInvoice = await db.invoice.create({
      data: {
        invoiceNumber: "ANCIENNE-1",
        patientId: model.patientId,
        type: "CONSULTATION",
        status: "PAID",
        amountFcfa: 500_000,
        paidAmountFcfa: 500_000,
        issuedById: cashier.id,
        paidAt: new Date("2026-12-28T10:00:00.000Z"),
        createdAt: new Date("2026-12-28T10:00:00.000Z"),
      },
    });
    const cashBefore = await receptionCash();
    assert.ok(cashBefore > 700);
    const pendingBefore = (await api.gest.get("/gestionnaire/day-closures")).data.pendingCount;
    const old = await db.receptionDayClosure.create({
      data: {
        receptionistId: cashier.id,
        businessDate: oldDay,
        closedAt: new Date("2026-12-28T15:00:00.000Z"),
        collectedFcfa: 50_000,
        expensesFcfa: 0,
        netFcfa: 50_000,
      },
    });
    const oldPharmacy = await db.pharmacyDayClosure.create({
      data: {
        pharmacistId: fx.users.pharmacist.id,
        businessDate: oldDay,
        salesCount: 1,
        returnsCount: 0,
        grossSalesFcfa: 9_000,
        returnsFcfa: 0,
        netFcfa: 9_000,
      },
    });
    // Dépense saisie avant le décaissement du test précédent : elle doit rester déduite du solde.
    const oldExpense = await db.clinicExpense.create({
      data: {
        businessDate: oldDay,
        createdAt: new Date("2026-12-28T10:00:00.000Z"),
        amountFcfa: 700,
        label: "Ancienne dépense",
        paidById: cashier.id,
        recordedById: cashier.id,
      },
    });
    // La clôture pharmacie (9 000) entre dans le solde, la dépense (700) en sort.
    assert.equal(await receptionCash(), cashBefore + 9_000 - 700);

    const all = (await api.gest.get("/gestionnaire/day-closures")).data;
    assert.equal(all.pendingCount, pendingBefore);
    assert.equal(all.receptionCashFcfa, await receptionCash());
    for (const id of [old.id, oldPharmacy.id]) {
      assert.equal(all.closures.find((row: any) => row.id === id).status, "archived");
      assert.equal(await openClosure(id), undefined);
    }
    for (const [id, source] of [[old.id, "reception"], [oldPharmacy.id, "pharmacie"]]) {
      const res = await api.gest.post(`/gestionnaire/day-closures/${id}/validate`, {
        source,
        expectedCashFcfa: source === "reception" ? 50_000 : 9_000,
        physicalCashFcfa: 1,
      });
      assert.equal(res.status, 409, JSON.stringify(res.data));
    }

    // Une ancienne part médecin ne baisse pas la somme attendue des nouvelles clôtures.
    const { closureDoctorShareCashFcfa, outstandingDoctorShareCashFcfa } = await import(
      "../../src/lib/doctor-share-cash.js"
    );
    const [closureShares, allShares] = [
      await closureDoctorShareCashFcfa(db),
      await outstandingDoctorShareCashFcfa(db),
    ];
    const claim = await db.doctorShareClaim.create({
      data: {
        employeeId: doctor.employeeId!,
        doctorUserId: doctor.id,
        kind: "CONSULTATION",
        amountFcfa: 1_200,
        businessDate: oldDay,
        status: "SETTLED_CASH",
        settledAt: new Date("2026-12-28T12:00:00.000Z"),
        requestedById: doctor.id,
      },
    });
    assert.equal(await closureDoctorShareCashFcfa(db), closureShares);
    assert.equal(await outstandingDoctorShareCashFcfa(db), allShares + 1_200);

    const { runWithAppDataDeleteUnlock } = await import("../../src/lib/db-delete-guard.js");
    await runWithAppDataDeleteUnlock("script", async () => {
      await db.doctorShareClaim.deleteMany({ where: { id: claim.id } });
      await db.clinicExpense.deleteMany({ where: { id: oldExpense.id } });
      await db.invoice.deleteMany({ where: { id: oldInvoice.id } });
      await db.receptionDayClosure.deleteMany({ where: { id: old.id } });
      await db.pharmacyDayClosure.deleteMany({ where: { id: oldPharmacy.id } });
    });
  });

  it("valide aussi la clôture de la pharmacie, ventes tardives comprises", async () => {
    const soldeSansPharmacie = await soldeCaisse();
    assert.equal((await api.pharma.post("/pharmacie/day-closure")).status, 201);
    const row = await db.pharmacyDayClosure.findFirstOrThrow({
      where: { pharmacistId: fx.users.pharmacist.id },
    });
    const sale = await api.pharma.post("/pharmacie", {
      items: [{ productId: fx.product.id, quantity: 1 }],
    });
    assert.ok(sale.status < 300, JSON.stringify(sale.data));

    const open = await openClosure(row.id);
    assert.equal(open.source, "pharmacie");
    assert.equal(open.expectedCashFcfa, row.netFcfa + sale.data.total);
    // La clôture entre dans le solde sans validation.
    assert.equal(await soldeCaisse(), soldeSansPharmacie + open.expectedCashFcfa);

    const url = `/gestionnaire/day-closures/${row.id}/validate`;
    const body = {
      source: "pharmacie",
      expectedCashFcfa: open.expectedCashFcfa,
      physicalCashFcfa: open.expectedCashFcfa - 100,
    };
    const results = await Promise.all([api.gest.post(url, body), api.gest.post(url, body)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);

    assert.equal(await soldeCaisse(), soldeSansPharmacie + body.physicalCashFcfa);

    const history = await api.gest.get(`/gestionnaire/cash/history?from=${today}&to=${today}`);
    assert.equal(
      history.data.rows.find((r: any) => r.id === row.id)?.amountFcfa,
      body.physicalCashFcfa,
    );
    assert.equal((await api.gest.get(`/gestionnaire/cash/history/${row.id}`)).status, 200);

    const corrected = await api.gest.post(url, {
      ...body,
      currentCashFcfa: body.physicalCashFcfa,
      physicalCashFcfa: body.expectedCashFcfa,
    });
    assert.equal(corrected.status, 200, JSON.stringify(corrected.data));
    assert.equal(await soldeCaisse(), soldeSansPharmacie + body.expectedCashFcfa);
  });
});

describe("Audit global des flux sur les données de test", () => {
  it("ne trouve aucun écart", () => {
    const result = spawnSync("npx", ["tsx", "scripts/audit-flows.ts", today, today], {
      cwd: backendRoot,
      env: { ...process.env, ALWATAN_TEST_DATABASE_URL: testUrl },
      shell: process.platform === "win32",
      encoding: "utf-8",
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  });
});
