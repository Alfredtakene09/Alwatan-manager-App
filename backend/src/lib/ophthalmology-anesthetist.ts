import type { Prisma, PrismaClient } from "@prisma/client";
import { isOphthalmologyService } from "./operation-anesthetist.js";

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Ophtalmologie : une opération du catalogue ne porte jamais d'anesthésiste par défaut.
 * Retire l'anesthésiste et son % si la fiche en a un. Vrai si la fiche a changé.
 */
export async function stripOphthalmologyCatalogAnesthetist(db: Db, interventionId: string) {
  const type = await db.interventionType.findUnique({
    where: { id: interventionId },
    select: {
      anesthesiologistPercent: true,
      anesthesiologistId: true,
      anesthesiologistName: true,
      clinicService: { select: { name: true } },
    },
  });
  if (!type || !isOphthalmologyService(type.clinicService?.name)) return false;
  if (type.anesthesiologistPercent === 0 && !type.anesthesiologistId && !type.anesthesiologistName) {
    return false;
  }
  await db.interventionType.update({
    where: { id: interventionId },
    data: { anesthesiologistPercent: 0, anesthesiologistId: null, anesthesiologistName: null },
  });
  return true;
}
