/**
 * Ophtalmologie : retire l'anesthésiste et son % déjà enregistrés.
 * - fiches du catalogue (anesthésiste par défaut) ;
 * - opérations enregistrées : % anesthésiste à 0, la part revient à la clinique.
 * Les parts anesthésiste déjà réglées (DoctorShareClaim) ne sont supprimées qu'avec --claims.
 *
 * Simulation : npx tsx scripts/clear-ophthalmology-anesthetists.ts
 * Appliquer   : npx tsx scripts/clear-ophthalmology-anesthetists.ts --apply [--claims]
 */
import { DoctorShareKind } from "@prisma/client";
import { prisma } from "../src/lib/db.js";
import { runWithAppDataDeleteUnlock } from "../src/lib/db-delete-guard.js";

const apply = process.argv.includes("--apply");
const withClaims = process.argv.includes("--claims");
const ophthalmology = { name: { contains: "ophtalm", mode: "insensitive" as const } };

async function main() {
  const types = await prisma.interventionType.findMany({
    where: {
      clinicService: ophthalmology,
      OR: [
        { anesthesiologistPercent: { gt: 0 } },
        { anesthesiologistId: { not: null } },
        { anesthesiologistName: { not: null } },
      ],
    },
    select: { id: true, label: true, anesthesiologistPercent: true },
  });

  const cases = (
    await prisma.surgeryCase.findMany({
      where: { interventionType: { clinicService: ophthalmology } },
      select: {
        id: true,
        status: true,
        totalCostFcfa: true,
        surgeonShareFcfa: true,
        anesthesiologistId: true,
        anesthesiologistPercent: true,
        interventionType: { select: { label: true, anesthesiologistPercent: true } },
      },
    })
  ).filter(
    (surgery) =>
      !!surgery.anesthesiologistId ||
      (surgery.anesthesiologistPercent ?? surgery.interventionType.anesthesiologistPercent) > 0,
  );

  const claims = await prisma.doctorShareClaim.findMany({
    where: {
      kind: DoctorShareKind.OPERATION_ASSISTANT,
      surgeryCase: { interventionType: { clinicService: ophthalmology } },
    },
    select: { id: true, status: true, amountFcfa: true },
  });

  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "simulation",
        catalogue: types.map((type) => `${type.label} (${type.anesthesiologistPercent} %)`),
        operations: cases.length,
        partsAnesthesisteReglees: {
          nombre: claims.length,
          totalFcfa: claims.reduce((sum, claim) => sum + claim.amountFcfa, 0),
          supprimees: apply && withClaims,
        },
      },
      null,
      2,
    ),
  );
  if (!apply) return;

  await prisma.$transaction(async (tx) => {
    await tx.interventionType.updateMany({
      where: { id: { in: types.map((type) => type.id) } },
      data: { anesthesiologistPercent: 0, anesthesiologistId: null, anesthesiologistName: null },
    });
    for (const surgery of cases) {
      await tx.surgeryCase.update({
        where: { id: surgery.id },
        data: {
          anesthesiologistId: null,
          anesthesiologistPercent: 0,
          clinicShareFcfa: Math.max(0, surgery.totalCostFcfa - surgery.surgeonShareFcfa),
        },
      });
    }
    if (withClaims) {
      await tx.surgeryCase.updateMany({
        where: {
          interventionType: { clinicService: ophthalmology },
          anesthesiologistPercent: 0,
          assistantPaidAt: { not: null },
        },
        data: { assistantPaidAt: null },
      });
    }
    if (withClaims && claims.length) {
      await tx.doctorShareClaim.deleteMany({ where: { id: { in: claims.map((claim) => claim.id) } } });
    }
  });
  console.log("Terminé.");
}

runWithAppDataDeleteUnlock("script", main)
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
