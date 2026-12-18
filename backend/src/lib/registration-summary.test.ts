import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConsultationQuotaMode, DoctorCompensationType, InvoiceStatus, InvoiceType, UserRole } from "@prisma/client";
import {
  clinicRemainderFcfa,
  consultationShare,
  consultationTariffAmount,
  exactRegistrationService,
  operationActName,
  operationLineLabel,
  registrationActivityPatientCounts,
  registrationActivityDoctorShares,
  registrationExamActivityKey,
  registrationServiceLabel,
  usesCollectedRegistrationRules,
  operationShare,
  ORTHO_TRAUMA_SERVICE,
  examCountCarrierIds,
  registrationExamQuantity,
  registrationLineIdentity,
  summarizeRegistrationInvoices,
} from "./registration-summary.js";
import { consultationServiceName } from "./day-closure-sales.js";

type ShareInvoice = Parameters<typeof operationShare>[0];

function david() {
  return {
    role: UserRole.MEDECIN,
    employee: {
      isMedecin: true,
      doctorCompensationType: DoctorCompensationType.QUOTA as DoctorCompensationType,
      consultationQuotaMode: ConsultationQuotaMode.PERCENT,
      consultationQuotaPercent: 50,
      consultationQuotaFcfa: null,
      consultationTotalFcfa: null as number | null,
      surgeryQuotaPercent: 30 as number | null,
    },
  };
}

describe("parts médecin à l'export", () => {
  it("applique 50 % du médecin sur le montant de consultation", () => {
    const invoice = {
      visit: {
        consultation: { doctor: david() },
        assignedDoctor: null,
      },
    } as ShareInvoice;
    const share = consultationShare(invoice, 20_000);
    assert.equal(share.percent, 50);
    assert.equal(share.shareFcfa, 10_000);
  });

  it("applique 30 % du médecin sur le montant d'opération, pas le % du catalogue", () => {
    const invoice = {
      visit: null,
      surgeryCase: {
        surgeon: david(),
        surgeonShareFcfa: 70_000,
        totalCostFcfa: 100_000,
        interventionType: { surgeonPercent: 70, clinicService: null },
      },
    } as ShareInvoice;
    const share = operationShare(invoice, 100_000);
    assert.equal(share.percent, 30);
    assert.equal(share.shareFcfa, 30_000);
  });

  it("reprend le % chirurgie mis à jour même si le médecin n'est pas en quota", () => {
    const surgeon = david();
    surgeon.employee.doctorCompensationType = DoctorCompensationType.FIXED_SALARY;
    surgeon.employee.surgeryQuotaPercent = 30;
    const invoice = {
      visit: null,
      surgeryCase: {
        surgeon,
        surgeonShareFcfa: 70_000,
        totalCostFcfa: 100_000,
        interventionType: { surgeonPercent: 70, clinicService: null },
      },
    } as ShareInvoice;
    const share = operationShare(invoice, 100_000);
    assert.equal(share.percent, 30);
    assert.equal(share.shareFcfa, 30_000);
  });

  it("reprend le % du catalogue quand la fiche n'a pas de taux chirurgie", () => {
    const surgeon = david();
    surgeon.employee.surgeryQuotaPercent = null;
    const invoice = {
      visit: null,
      surgeryCase: {
        surgeon,
        surgeonPercent: null,
        surgeonShareFcfa: 0,
        totalCostFcfa: 0,
        interventionType: { surgeonPercent: 70, clinicService: null },
      },
    } as ShareInvoice;
    const share = operationShare(invoice, 375_000);
    assert.equal(share.percent, 70);
    assert.equal(share.shareFcfa, 262_500);
  });

  it("applique le % enregistré sur l'opération, même s'il diffère de la fiche", () => {
    const invoice = {
      visit: null,
      surgeryCase: {
        surgeon: david(),
        surgeonPercent: 40,
        surgeonShareFcfa: 70_000,
        totalCostFcfa: 100_000,
        interventionType: { surgeonPercent: 70, clinicService: null },
      },
    } as ShareInvoice;
    const share = operationShare(invoice, 100_000);
    assert.equal(share.percent, 40);
    assert.equal(share.shareFcfa, 40_000);
  });

  it("ajoute les 11 % de l'anesthésiste à la part des médecins", () => {
    const invoice = {
      visit: null,
      surgeryCase: {
        surgeon: david(),
        surgeonPercent: 30,
        surgeonShareFcfa: 30_000,
        totalCostFcfa: 100_000,
        interventionType: {
          surgeonPercent: 30,
          anesthesiologistPercent: 11,
          anesthesiologistName: "AWAD",
          clinicService: null,
        },
      },
    } as ShareInvoice;
    const share = operationShare(invoice, 130_000);
    assert.equal(share.percent, 41);
    assert.equal(share.shareFcfa, 53_300);
  });

  it("reprend le % fiche de l'anesthésiste quand l'acte n'a pas de taux", () => {
    const invoice = {
      visit: null,
      surgeryCase: {
        surgeon: david(),
        surgeonPercent: 30,
        surgeonShareFcfa: 30_000,
        totalCostFcfa: 100_000,
        interventionType: {
          surgeonPercent: 30,
          anesthesiologistPercent: 0,
          anesthesiologist: {
            role: UserRole.MEDECIN,
            firstName: "MHT",
            lastName: "AWAD",
            employee: {
              isMedecin: true,
              doctorCompensationType: DoctorCompensationType.QUOTA,
              consultationQuotaMode: ConsultationQuotaMode.PERCENT,
              consultationQuotaPercent: null,
              consultationQuotaFcfa: null,
              consultationTotalFcfa: null,
              surgeryQuotaPercent: 11,
            },
          },
          clinicService: null,
        },
      },
    } as ShareInvoice;
    const share = operationShare(invoice, 100_000);
    assert.equal(share.percent, 41);
    assert.equal(share.shareFcfa, 41_000);
  });

  it("ajoute l'anesthésiste du catalogue quand l'opération n'a pas de dossier bloc", () => {
    const invoice = {
      visit: {
        assignedDoctor: david(),
        consultation: { doctor: david() },
      },
      surgeryCase: null,
      catalogOperation: {
        surgeonPercent: 30,
        anesthesiologistPercent: 11,
        anesthesiologistName: "AWAD",
        anesthesiologist: null,
      },
    } as ShareInvoice;
    const share = operationShare(invoice, 250_000);
    assert.equal(share.percent, 41);
    assert.equal(share.shareFcfa, 102_500);
  });

  it("applique le % opération au montant encaissé, pas à la part stockée du dossier", () => {
    const invoice = {
      visit: null,
      surgeryCase: {
        surgeon: david(),
        surgeonShareFcfa: 30_000,
        totalCostFcfa: 100_000,
        interventionType: { surgeonPercent: 30, clinicService: null },
      },
    } as ShareInvoice;
    const share = operationShare(invoice, 40_000);
    assert.equal(share.percent, 30);
    assert.equal(share.shareFcfa, 12_000);
  });

  it("remplace le montant encaissé par le prix de consultation actuel", () => {
    const doctor = david();
    doctor.employee.consultationTotalFcfa = 20_000;
    const invoice = {
      type: InvoiceType.CONSULTATION,
      visit: {
        reductionFcfa: 0,
        consultation: { doctor },
        assignedDoctor: null,
      },
    } as ShareInvoice;
    assert.equal(consultationTariffAmount(invoice, 5_000), 20_000);
  });

  it("conserve une réduction et ignore les lignes qui ne sont pas une consultation", () => {
    const doctor = david();
    doctor.employee.consultationTotalFcfa = 20_000;
    const invoice = {
      type: InvoiceType.CONSULTATION,
      visit: {
        reductionFcfa: 2_000,
        consultation: { doctor },
        assignedDoctor: null,
      },
    } as ShareInvoice;
    assert.equal(consultationTariffAmount(invoice, 5_000), 18_000);
    const exam = { ...invoice, type: InvoiceType.LAB_EXAM } as ShareInvoice;
    assert.equal(consultationTariffAmount(exam, 5_000), 5_000);
  });

  it("retient le montant modifié sur la ligne, pas l'ancien tarif de la fiche", () => {
    const doctor = david();
    doctor.employee.consultationTotalFcfa = 20_000;
    const invoice = {
      type: InvoiceType.CONSULTATION,
      visit: {
        consultationFeeFcfa: 8_000,
        reductionFcfa: 0,
        consultation: { doctor },
        assignedDoctor: null,
      },
    } as ShareInvoice;
    assert.equal(consultationTariffAmount(invoice, 20_000), 8_000);
  });

  it("place la consultation dans le service modifié du dossier", () => {
    assert.equal(registrationServiceLabel("consultation", "Pédiatrie", "Gynécologie"), "Gynécologie");
    assert.equal(registrationServiceLabel("operation", "Ophtalmologie", "Gynécologie"), "Ophtalmologie");
  });

  it("compte une consultation renvoyée dans le service de la visite", () => {
    assert.equal(
      consultationServiceName({
        visit: {
          assignedClinicService: { name: "Généraliste" },
          patient: { service: "Pédiatrie" },
        },
      }),
      "Généraliste",
    );
  });

  it("rattache une opération au service enregistré quand l'acte n'est que le nom d'un autre service", () => {
    assert.equal(
      exactRegistrationService({
        group: "operation",
        classifiedLabel: "Ophtalmologie",
        recordedService: "Gynécologie",
        operationName: "Ophtalmologie",
      }),
      "Gynécologie",
    );
    assert.equal(
      exactRegistrationService({
        group: "operation",
        classifiedLabel: "Ophtalmologie",
        recordedService: "Gynécologie",
        operationName: "Trichiasis",
      }),
      "Ophtalmologie",
    );
    assert.equal(operationLineLabel("Gynécologie", "Gynécologie"), "Gynécologie");
    assert.equal(operationLineLabel("Gynécologie", "Césarienne"), "Gynécologie (Césarienne)");
  });
});

describe("lignes d'opérations à l'export", () => {
  it("détaille chaque opération avec le service et l'acte entre parenthèses", () => {
    const cesarienne = registrationLineIdentity({
      group: "operation",
      serviceLabel: "Gynécologie",
      operationName: "Césarienne",
      invoiceId: "inv-1",
    });
    const autre = registrationLineIdentity({
      group: "operation",
      serviceLabel: "Gynécologie",
      operationName: "Césarienne",
      invoiceId: "inv-2",
    });
    assert.equal(cesarienne.service, "Gynécologie (Césarienne)");
    assert.equal(cesarienne.serviceName, "Gynécologie");
    assert.equal(cesarienne.operationName, "Césarienne");
    assert.notEqual(cesarienne.key, autre.key);
  });

  it("fusionne orthopédie et traumatologie, toutes opérations confondues", () => {
    const ortho = registrationLineIdentity({
      group: "operation",
      serviceLabel: "ORTHOPEDIE",
      operationName: "Prothèse",
      invoiceId: "inv-o",
    });
    const trauma = registrationLineIdentity({
      group: "operation",
      serviceLabel: "Tromatologie",
      operationName: "Prothèse",
      invoiceId: "inv-t",
    });
    const fracture = registrationLineIdentity({
      group: "operation",
      serviceLabel: "Traumatologie",
      operationName: "Fracture",
      invoiceId: "inv-f",
    });
    assert.equal(ORTHO_TRAUMA_SERVICE, "Orthopédie & Tromatologie");
    assert.equal(ortho.service, "Orthopédie & Tromatologie");
    assert.equal(ortho.serviceName, "Orthopédie & Tromatologie");
    assert.equal(ortho.operationName, null);
    assert.equal(trauma.service, ortho.service);
    assert.equal(fracture.service, ortho.service);
    assert.equal(ortho.key, trauma.key);
    assert.equal(ortho.key, fracture.key);
  });

  it("laisse les consultations cumulées par service", () => {
    const line = registrationLineIdentity({
      group: "consultation",
      serviceLabel: "Gynécologie",
      operationName: null,
      invoiceId: "inv-c",
    });
    assert.equal(line.service, "Gynécologie");
    assert.equal(line.serviceName, "Gynécologie");
    assert.equal(line.operationName, null);
    assert.equal(line.key, "consultation\u0000Gynécologie");
  });

  it("fusionne les consultations orthopédie et traumatologie", () => {
    const ortho = registrationLineIdentity({
      group: "consultation",
      serviceLabel: "Orthopédie",
      operationName: null,
      invoiceId: "inv-co",
    });
    const trauma = registrationLineIdentity({
      group: "consultation",
      serviceLabel: "Tromatologie",
      operationName: null,
      invoiceId: "inv-ct",
    });
    assert.equal(ortho.service, ORTHO_TRAUMA_SERVICE);
    assert.equal(trauma.service, ORTHO_TRAUMA_SERVICE);
    assert.equal(ortho.key, trauma.key);
  });

  it("compte les examens une seule fois quand deux factures partagent la même liste", () => {
    const notes = "Examens prescrits (Radio) : Cheville, Pied\nExamens facturés (Radio) : Cheville, Pied";
    const visit = { consultation: { clinicalNotes: notes } };
    const carriers = examCountCarrierIds([
      {
        id: "early",
        patientId: "p1",
        billingExamKind: "radio",
        paidAt: new Date("2026-10-16T08:00:00Z"),
        visit,
      },
      {
        id: "last",
        patientId: "p1",
        billingExamKind: "radio",
        paidAt: new Date("2026-10-16T11:00:00Z"),
        visit,
      },
    ]);
    assert.deepEqual([...carriers], ["last"]);
    assert.equal(registrationExamQuantity({ billingExamKind: "radio", visit }), 2);
  });

  it("attribue la quantité à la facture du dernier versement, pas à la plus récente facture créée", () => {
    const notes = "Examens prescrits (Radio) : Cheville, Pied\nExamens facturés (Radio) : Cheville, Pied";
    const visit = { consultation: { clinicalNotes: notes } };
    const carriers = examCountCarrierIds([
      {
        id: "last-paid",
        patientId: "p1",
        billingExamKind: "radio",
        createdAt: new Date("2026-10-15T08:00:00Z"),
        payments: [{ paidAt: new Date("2026-10-18T11:00:00Z") }],
        visit,
      },
      {
        id: "last-created",
        patientId: "p1",
        billingExamKind: "radio",
        createdAt: new Date("2026-10-17T11:00:00Z"),
        payments: [{ paidAt: new Date("2026-10-18T09:00:00Z") }],
        visit,
      },
    ]);
    assert.deepEqual([...carriers], ["last-paid"]);
  });

  it("compte chaque examen de radiologie, pas la ligne", () => {
    const qty = registrationExamQuantity({
      billingExamKind: "radio",
      visit: {
        consultation: {
          clinicalNotes: "Examens prescrits (Radio) : Cheville, Pied",
        },
      },
    });
    assert.equal(qty, 2);
  });

  it("ne compte que les examens déjà facturés quand la prescription en contient d'autres", () => {
    const qty = registrationExamQuantity({
      billingExamKind: "examen",
      visit: {
        consultation: {
          clinicalNotes: [
            "Examens prescrits (Laboratoire) : NFS, Glycémie",
            "Examens facturés (Laboratoire) : NFS",
          ].join("\n"),
        },
      },
    });
    assert.equal(qty, 1);
  });

  it("laisse une consultation hors du décompte des examens", () => {
    assert.equal(registrationExamQuantity({ billingExamKind: null, visit: null }), null);
  });

  it("prend le libellé du catalogue, puis la prescription", () => {
    const catalog = operationActName({
      surgeryCase: { interventionType: { label: "  Appendicectomie  " } },
      visit: null,
    } as Parameters<typeof operationActName>[0]);
    assert.equal(catalog, "Appendicectomie");
  });
});

describe("cartes d'enregistrement", () => {
  const invoice = (partial: Record<string, unknown>) =>
    partial as Parameters<typeof registrationActivityPatientCounts>[0][number];

  it("regroupe imagerie et radiologie dans le compteur radio", () => {
    assert.equal(registrationExamActivityKey("Imagerie"), "radio");
    assert.equal(registrationExamActivityKey("Radiologie"), "radio");
    assert.equal(registrationExamActivityKey("Imagerie médicale"), "radio");
  });

  it("répartit les parts médecin par activité pour les cartes filtrées", () => {
    assert.deepEqual(
      registrationActivityDoctorShares(
        [
          { group: "consultation", serviceName: "Consultations", doctorShareFcfa: 500 },
          { group: "exam", serviceName: "Laboratoire", doctorShareFcfa: 100 },
          { group: "other", serviceName: "Radiologie", doctorShareFcfa: 200 },
          { group: "other", serviceName: "Echographie", doctorShareFcfa: 300 },
          { group: "hospitalization", serviceName: "Hospitalisation", doctorShareFcfa: 400 },
        ],
        600,
      ),
      {
        consultation: 500,
        operation: 600,
        exam: 100,
        hospitalization: 400,
        radio: 200,
        echo: 300,
      },
    );
  });

  it("préfère la part des opérations calculée sur la période au cumul global", () => {
    const shares = registrationActivityDoctorShares(
      [{ group: "operation", serviceName: "Chirurgie", doctorShareFcfa: 250 }],
      600,
    );
    assert.equal(shares.operation, 250);
  });

  it("compte une facture dans une seule carte et ignore un montant nul", () => {
    const counts = registrationActivityPatientCounts([
      invoice({
        patientId: "pat-op",
        type: InvoiceType.LAB_EXAM,
        amountFcfa: 275_000,
        billingExamKind: "operation",
        surgeryCaseId: "case-1",
        hospitalizationId: null,
        visit: null,
        hospitalization: null,
      }),
      invoice({
        patientId: "pat-op",
        type: InvoiceType.LAB_EXAM,
        amountFcfa: 10_000,
        billingExamKind: "examen",
        surgeryCaseId: null,
        hospitalizationId: null,
        visit: null,
        hospitalization: null,
      }),
      invoice({
        patientId: "pat-radio",
        type: InvoiceType.LAB_EXAM,
        amountFcfa: 10_000,
        billingExamKind: "radio",
        surgeryCaseId: null,
        hospitalizationId: null,
        visit: null,
        hospitalization: null,
      }),
      invoice({
        patientId: "pat-consult",
        type: InvoiceType.CONSULTATION,
        amountFcfa: 5_000,
        billingExamKind: null,
        surgeryCaseId: null,
        hospitalizationId: null,
        visit: { consultationFeeFcfa: 5_000, reductionFcfa: 0, consultation: null },
        hospitalization: null,
      }),
      invoice({
        patientId: "pat-empty",
        type: InvoiceType.CONSULTATION,
        amountFcfa: 0,
        billingExamKind: null,
        surgeryCaseId: null,
        hospitalizationId: null,
        visit: null,
        hospitalization: null,
      }),
      invoice({
        patientId: "pat-hosp",
        type: InvoiceType.HOSPITALIZATION_FINAL,
        amountFcfa: 20_000,
        billingExamKind: null,
        surgeryCaseId: null,
        hospitalizationId: "stay-1",
        visit: null,
        hospitalization: { reductionFcfa: 0 },
      }),
    ]);

    assert.deepEqual(counts, {
      consultationPatients: 1,
      operationPatients: 1,
      examPatients: 1,
      hospitalizationPatients: 1,
      radioPatients: 1,
      echoPatients: 0,
    });
  });

  it("ignore une hospitalisation facturée mais pas encore encaissée à partir du 11 octobre", () => {
    const counts = registrationActivityPatientCounts([
      invoice({
        patientId: "pat-hosp",
        type: InvoiceType.HOSPITALIZATION_FINAL,
        status: InvoiceStatus.PENDING,
        amountFcfa: 50_000,
        paidAmountFcfa: 0,
        billingExamKind: null,
        surgeryCaseId: null,
        hospitalizationId: "stay-pending",
        visit: null,
        hospitalization: { reductionFcfa: 0 },
        patient: { createdAt: new Date("2026-10-11T08:00:00+01:00"), createdById: "faiza" },
      }),
    ]);
    assert.equal(counts.hospitalizationPatients, 0);
  });

  it("garde une hospitalisation facturée non payée sur un cumul déjà imprimé", () => {
    const counts = registrationActivityPatientCounts([
      invoice({
        patientId: "pat-hosp",
        type: InvoiceType.HOSPITALIZATION_FINAL,
        status: InvoiceStatus.PENDING,
        amountFcfa: 50_000,
        paidAmountFcfa: 0,
        billingExamKind: null,
        surgeryCaseId: null,
        hospitalizationId: "stay-old",
        visit: null,
        hospitalization: { reductionFcfa: 0 },
        patient: { createdAt: new Date("2026-10-09T08:00:00+01:00"), createdById: "faiza" },
      }),
    ]);
    assert.equal(counts.hospitalizationPatients, 1);
  });

  it("applique le nouveau calcul le 10 octobre seulement pour Monera", () => {
    const monera = "cms68f3cz00g7u9y0eo6otc4j";
    const day = new Date("2026-10-10T12:00:00+01:00");
    assert.equal(
      usesCollectedRegistrationRules({
        patient: { createdAt: day, createdById: "faiza" },
        issuedById: "faiza",
      }),
      false,
    );
    assert.equal(
      usesCollectedRegistrationRules({
        patient: { createdAt: day, createdById: monera },
      }),
      true,
    );
    assert.equal(
      usesCollectedRegistrationRules({
        patient: { createdAt: new Date("2026-10-11T08:00:00+01:00"), createdById: "faiza" },
      }),
      true,
    );
    assert.equal(
      usesCollectedRegistrationRules({
        patient: { createdAt: new Date("2026-09-14T08:00:00+01:00"), createdById: monera },
      }),
      false,
    );
    assert.equal(
      usesCollectedRegistrationRules({
        billingExamKind: "radio",
        createdAt: new Date("2026-09-14T08:00:00+01:00"),
        paidAt: null,
        payments: [{ paidAt: new Date("2026-10-18T11:00:00+01:00") }],
        patient: { createdAt: new Date("2026-09-14T08:00:00+01:00"), createdById: "faiza" },
      }),
      true,
    );
  });

  it("fait totaliser 100 % la part médecins, la part clinique et le reste", () => {
    const amount = 500_000;
    const doctors = Math.round((amount * 30) / 100);
    const clinic = clinicRemainderFcfa(amount, doctors);
    assert.equal(doctors, 150_000);
    assert.equal(clinic, 350_000);
    assert.equal(doctors + clinic, amount);
    assert.equal(clinicRemainderFcfa(10_000, 12_000), 0);
  });

  it("ignore un examen qui n'est pas payé", () => {
    const counts = registrationActivityPatientCounts([
      invoice({
        patientId: "pat-unpaid",
        type: InvoiceType.LAB_EXAM,
        status: InvoiceStatus.PENDING,
        amountFcfa: 8_000,
        paidAmountFcfa: 0,
        billingExamKind: "examen",
        surgeryCaseId: null,
        hospitalizationId: null,
        visit: null,
        hospitalization: null,
      }),
      invoice({
        patientId: "pat-paid",
        type: InvoiceType.LAB_EXAM,
        status: InvoiceStatus.PAID,
        amountFcfa: 8_000,
        paidAmountFcfa: 8_000,
        billingExamKind: "examen",
        surgeryCaseId: null,
        hospitalizationId: null,
        visit: null,
        hospitalization: null,
      }),
    ]);
    assert.equal(counts.examPatients, 1);
  });
});

describe("noms des médecins dans le cumul exporté", () => {
  type Priced = Parameters<typeof summarizeRegistrationInvoices>[0][number];
  const doctor = (id: string, firstName: string, lastName: string) => ({
    id,
    firstName,
    lastName,
    ...david(),
  });
  const consultation = (id: string, patientId: string, doc: ReturnType<typeof doctor>, amountFcfa: number) =>
    ({
      id,
      patientId,
      type: InvoiceType.CONSULTATION,
      status: InvoiceStatus.PAID,
      amountFcfa,
      paidAmountFcfa: amountFcfa,
      billingExamKind: null,
      surgeryCaseId: null,
      hospitalizationId: null,
      createdAt: new Date(2026, 9, 20, 9),
      paidAt: new Date(2026, 9, 20, 9),
      payments: [],
      surgeryCase: null,
      hospitalization: null,
      visit: {
        consultationFeeFcfa: amountFcfa,
        reductionFcfa: 0,
        assignedDoctor: doc,
        patient: { service: "Gynécologie" },
        consultation: { doctor: doc, clinicalNotes: null },
      },
    }) as unknown as Priced;

  it("donne le nom de chaque médecin d'une ligne de consultation, avec sa part", () => {
    const lines = summarizeRegistrationInvoices([
      consultation("c1", "p1", doctor("d1", "Awa", "Moussa"), 10_000),
      consultation("c2", "p2", doctor("d2", "Ali", "Hassan"), 20_000),
    ]);
    const line = lines.find((row) => row.group === "consultation");
    assert.ok(line, "ligne de consultation");
    assert.deepEqual(line.doctorNames, ["Ali Hassan", "Awa Moussa"]);
    assert.equal(line.doctorShareFcfa, 15_000);
    const byDoctor = line.doctorShares.reduce((sum, entry) => sum + entry.shareFcfa, 0);
    assert.equal(byDoctor, line.doctorShareFcfa);
    assert.equal(line.doctorShareFcfa + line.clinicShareFcfa, line.amountFcfa);
  });

  it("ne laisse jamais une part médecin sans nom quand le médecin est connu", () => {
    const lines = summarizeRegistrationInvoices([
      consultation("c3", "p3", doctor("d3", "Dr Fatime", "Saleh"), 8_000),
    ]);
    for (const line of lines) {
      if (line.doctorShareFcfa > 0) assert.ok(line.doctorNames.length > 0, line.service);
    }
    assert.deepEqual(lines[0]?.doctorNames, ["Fatime Saleh"]);
  });

  it("calcule la part clinique sur les versements réellement encaissés pendant la période", () => {
    const from = new Date(2026, 9, 20);
    const to = new Date(2026, 9, 21);
    const partial = {
      ...consultation("c4", "p4", doctor("d4", "Awa", "Moussa"), 20_000),
      payments: [{ amountFcfa: 6_000, paidAt: new Date(2026, 9, 20, 10) }],
      _count: { payments: 2 },
    } as Priced;

    const [line] = summarizeRegistrationInvoices([partial], { from, to });
    assert.equal(line?.amountFcfa, 6_000);
    assert.equal(line?.doctorShareFcfa, 3_000);
    assert.equal(line?.clinicShareFcfa, 3_000);
  });

  it("n'inclut pas les versements antérieurs au filtre de période", () => {
    const from = new Date(2026, 9, 21);
    const to = new Date(2026, 9, 22);
    const previousPayment = {
      ...consultation("c5", "p5", doctor("d5", "Awa", "Moussa"), 20_000),
      payments: [],
      _count: { payments: 1 },
    } as Priced;

    assert.deepEqual(summarizeRegistrationInvoices([previousPayment], { from, to }), []);
  });
});

describe("acte d'odontologie d'un patient externe", () => {
  type Priced = Parameters<typeof summarizeRegistrationInvoices>[0][number];
  const dentist = {
    id: "atif",
    firstName: "ATIF",
    lastName: "ALI MUSA",
    role: UserRole.MEDECIN,
    employee: { ...david().employee, consultationQuotaPercent: 75, surgeryQuotaPercent: 40 },
  };
  const act = (id: string, kind: string, visitNotes: string | null) =>
    ({
      id,
      patientId: `p-${id}`,
      type: InvoiceType.LAB_EXAM,
      status: InvoiceStatus.PAID,
      amountFcfa: 15_000,
      paidAmountFcfa: 15_000,
      billingExamKind: kind,
      surgeryCaseId: null,
      hospitalizationId: null,
      createdAt: new Date(2026, 10, 21, 9),
      paidAt: new Date(2026, 10, 21, 9),
      payments: [],
      surgeryCase: null,
      hospitalization: null,
      visit: {
        consultationFeeFcfa: null,
        reductionFcfa: 0,
        notes: visitNotes,
        assignedDoctor: dentist,
        patient: { service: "Odontologie" },
        consultation: { doctor: dentist, clinicalNotes: null },
      },
    }) as unknown as Priced;

  it("reste un examen mais donne au médecin son % de consultation", () => {
    const [line] = summarizeRegistrationInvoices([act("o1", "odonto", "PATIENT_EXTERNE")]);
    assert.equal(line?.group, "exam");
    assert.equal(line?.doctorShareFcfa, 11_250);
    assert.equal(line?.doctorPercent, 75);
    assert.deepEqual(line?.doctorNames, ["ATIF ALI MUSA"]);
    assert.equal((line?.doctorShareFcfa ?? 0) + (line?.clinicShareFcfa ?? 0), 15_000);
  });

  it("ne donne toujours pas de part sur un examen de laboratoire", () => {
    const [line] = summarizeRegistrationInvoices([act("l1", "examen", "PATIENT_EXTERNE")]);
    assert.equal(line?.doctorShareFcfa ?? 0, 0);
  });
});
