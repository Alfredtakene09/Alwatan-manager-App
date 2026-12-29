import { createRouter, createWebHistory } from 'vue-router'
import { isStaleBundleError, recoverFromStaleBundle } from '@/composables/usePwaUpdate'
import { useAuthStore } from '@/stores/auth'
import { canAccessAnyModule, canManageLabStock, canManagePharmacyCatalog, getDefaultRoute } from '@/lib/roles'
import { isUiActionAllowed } from '@/lib/ui-actions'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', name: 'login', component: () => import('@/views/LoginView.vue'), meta: { public: true } },
    {
      path: '/',
      component: () => import('@/layouts/AppLayout.vue'),
      children: [
        { path: '', redirect: '/login' },
        { path: 'dashboard', name: 'dashboard', component: () => import('@/views/DashboardView.vue'), meta: { module: 'dashboard', dashboard: true } },
        { path: 'reception', name: 'reception-dashboard', component: () => import('@/views/ReceptionDashboardView.vue'), meta: { module: 'reception' } },
        {
          path: 'reception/tableau-de-bord',
          name: 'reception-tableau-de-bord',
          component: () => import('@/views/dashboard/ReceptionDashboardStatsView.vue'),
          meta: { module: 'reception', dashboard: true },
        },
        { path: 'reception/etat-patients', name: 'reception-etat', component: () => import('@/views/ReceptionQueueView.vue'), meta: { module: 'reception' } },
        {
          path: 'reception/comptabilite',
          redirect: '/reception',
        },
        {
          path: 'reception/en-attente-paiement',
          name: 'reception-en-attente-paiement',
          component: () => import('@/views/comptabilite/ComptabiliteAttentePaiementView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/examens-payes',
          name: 'reception-examens-payes',
          component: () => import('@/views/comptabilite/ComptabiliteExamensPayesView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/examens-payes/reclamations',
          name: 'reception-examens-reclamations',
          component: () => import('@/views/comptabilite/ComptabiliteExamReclamationsView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/laboratoire',
          name: 'reception-laboratoire',
          component: () => import('@/views/reception/ReceptionLabQueueView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/laboratoire/dossier/:visitId',
          name: 'reception-laboratoire-dossier',
          component: () => import('@/views/LaboratoireDossierView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/patient-externe',
          name: 'reception-patient-externe',
          component: () => import('@/views/reception/ReceptionExternalPatientView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/patient-personnel',
          name: 'reception-patient-personnel',
          component: () => import('@/views/reception/ReceptionStaffPatientView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/patient-ong',
          name: 'reception-patient-ong',
          component: () => import('@/views/reception/ReceptionOngPatientView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/operations',
          name: 'reception-operations',
          component: () => import('@/views/reception/ReceptionOperationsView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/operations-attente',
          name: 'reception-operations-attente',
          component: () => import('@/views/operations/OperationsAttenteView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/operations-effectuees',
          name: 'reception-operations-effectuees',
          component: () => import('@/views/reception/ReceptionOperationsView.vue'),
          meta: { module: 'reception' },
        },
        {
          path: 'reception/depenses',
          redirect: '/reception',
        },
        { path: 'reception/bloc-operatoire', redirect: '/reception/operations-attente' },
        { path: 'reception/file-attente', redirect: '/reception/etat-patients' },
        { path: 'consultation', name: 'consultation', component: () => import('@/views/ConsultationView.vue'), meta: { module: 'consultation' } },
        { path: 'medecin/tableau-de-bord', redirect: '/consultation' },
        {
          path: 'medecin/deja-consulte',
          name: 'medecin-deja-consulte',
          component: () => import('@/views/MedecinDejaConsulteView.vue'),
          meta: { module: 'consultation' },
        },
        { path: 'medecin/labs', redirect: '/medecin/labs-attente' },
        {
          path: 'medecin/labs-attente',
          name: 'medecin-labs-attente',
          component: () => import('@/views/MedecinLabsAttenteView.vue'),
          meta: { module: 'consultation' },
        },
        {
          path: 'medecin/labs-resultats',
          name: 'medecin-labs-resultats',
          component: () => import('@/views/MedecinLabsResultatsView.vue'),
          meta: { module: 'consultation' },
        },
        {
          path: 'medecin/labs-resultats/dossier/:visitId',
          name: 'medecin-labs-resultats-dossier',
          component: () => import('@/views/MedecinLabResultatsDossierView.vue'),
          meta: { module: 'consultation' },
        },
        {
          path: 'medecin/operations',
          name: 'medecin-operations',
          component: () => import('@/views/MedecinOperationsView.vue'),
          meta: { module: 'consultation' },
        },
        {
          path: 'medecin/a-percevoir',
          redirect: '/consultation',
        },
        {
          path: 'medecin/nomenclature',
          name: 'medecin-nomenclature',
          component: () => import('@/views/MedecinExamCatalogView.vue'),
          meta: { module: 'consultation' },
        },
        {
          path: 'dossier-patient',
          name: 'dossier-patient',
          component: () => import('@/views/PatientDossierView.vue'),
          meta: { module: 'dossier-patient' },
        },
        { path: 'comptabilite', redirect: { name: 'dashboard' } },
        {
          path: 'comptabilite/tableau-de-bord',
          redirect: (to) =>
            to.query.tab === 'attente' ? '/comptabilite/en-attente-paiement' : { name: 'dashboard' },
        },
        { path: 'comptabilite/encaissements', redirect: { name: 'dashboard' } },
        { path: 'comptabilite/journal-encaissements', redirect: { name: 'dashboard' } },
        {
          path: 'hospitalisation',
          name: 'hospitalisation',
          component: () => import('@/views/HospitalisationView.vue'),
          meta: { module: 'hospitalisation' },
        },
        {
          path: 'comptabilite/parametres/salles',
          redirect: '/bloc-salles',
        },
        {
          path: 'comptabilite/salles-lits',
          redirect: '/hospitalisation',
        },
        {
          path: 'comptabilite/en-attente-paiement',
          name: 'comptabilite-en-attente-paiement',
          component: () => import('@/views/comptabilite/ComptabiliteAttentePaiementView.vue'),
          meta: { module: 'comptabilite', uiAction: 'comptabilite.exam_payments' },
        },
        {
          path: 'comptabilite/examens-payes',
          name: 'comptabilite-examens-payes',
          component: () => import('@/views/comptabilite/ComptabiliteExamensPayesView.vue'),
          meta: { module: 'comptabilite', uiAction: 'comptabilite.exam_payments' },
        },
        {
          path: 'comptabilite/examens-payes/reclamations',
          name: 'comptabilite-examens-reclamations',
          component: () => import('@/views/comptabilite/ComptabiliteExamReclamationsView.vue'),
          meta: { module: 'comptabilite', uiAction: 'comptabilite.exam_payments' },
        },
        {
          path: 'comptabilite/compte-rendu-caisse',
          redirect: '/gestionnaire/caisse',
        },
        {
          path: 'comptabilite/factures',
          name: 'comptabilite-factures',
          component: () => import('@/views/comptabilite/ComptabiliteFacturesView.vue'),
          meta: { module: 'comptabilite' },
        },
        {
          path: 'comptabilite/depenses',
          name: 'comptabilite-depenses',
          component: () => import('@/views/comptabilite/ComptabiliteDepensesView.vue'),
          meta: { module: 'comptabilite' },
        },
        {
          path: 'comptabilite/compte-rendu-receptions',
          redirect: { name: 'dashboard' },
        },
        {
          path: 'comptabilite/operations-attente',
          name: 'comptabilite-operations-attente',
          component: () => import('@/views/operations/OperationsAttenteView.vue'),
          meta: { module: 'comptabilite' },
        },
        {
          path: 'comptabilite/operations-effectuees',
          name: 'comptabilite-operations-effectuees',
          component: () => import('@/views/operations/OperationsEffectueesView.vue'),
          meta: { module: 'comptabilite' },
        },
        { path: 'comptabilite/bloc-operatoire', redirect: '/comptabilite/operations-attente' },
        {
          path: 'comptabilite/comptes-rendus',
          name: 'comptabilite-comptes-rendus',
          component: () => import('@/views/comptabilite/ComptabiliteComptesRendusView.vue'),
          meta: { module: 'comptabilite' },
        },
        {
          path: 'comptabilite/types-examen/examen',
          name: 'comptabilite-types-examen',
          component: () => import('@/views/comptabilite/exam-types/ComptabiliteExamCatalogTypesView.vue'),
          props: { kind: 'examen' },
          meta: { module: 'comptabilite', uiAction: 'catalog.exam_types' },
        },
        {
          path: 'comptabilite/types-examen/odonto',
          name: 'comptabilite-types-odonto',
          component: () => import('@/views/comptabilite/exam-types/ComptabiliteExamCatalogTypesView.vue'),
          props: { kind: 'odonto' },
          meta: { module: 'comptabilite', uiAction: 'catalog.exam_types' },
        },
        {
          path: 'comptabilite/types-examen/radio',
          name: 'comptabilite-types-radio',
          component: () => import('@/views/comptabilite/exam-types/ComptabiliteExamCatalogTypesView.vue'),
          props: { kind: 'radio' },
          meta: { module: 'comptabilite', uiAction: 'catalog.exam_types' },
        },
        {
          path: 'comptabilite/types-examen/echo',
          name: 'comptabilite-types-echo',
          component: () => import('@/views/comptabilite/exam-types/ComptabiliteExamCatalogTypesView.vue'),
          props: { kind: 'echo' },
          meta: { module: 'comptabilite', uiAction: 'catalog.exam_types' },
        },
        {
          path: 'comptabilite/types-examen/operation',
          name: 'comptabilite-types-operation',
          component: () => import('@/views/comptabilite/exam-types/ComptabiliteOperationTypesView.vue'),
          meta: { module: 'comptabilite', uiAction: 'catalog.operation_types' },
        },
        {
          path: 'bloc-salles',
          name: 'bloc-salles',
          component: () => import('@/views/BlocSallesView.vue'),
          meta: { module: 'bloc-salles', uiAction: 'hospitalisation.rooms' },
        },
        {
          path: 'bloc-salles/tableau-de-bord',
          name: 'bloc-salles-tableau-de-bord',
          component: () => import('@/views/dashboard/SoignantDashboardView.vue'),
          meta: { module: 'bloc-salles', dashboard: true },
        },
        { path: 'pharmacie', redirect: { name: 'pharmacie-caisse' } },
        {
          path: 'pharmacie/caisse',
          name: 'pharmacie-caisse',
          component: () => import('@/views/pharmacie/PharmacieCaisseView.vue'),
          meta: { module: 'pharmacie' },
        },
        {
          path: 'pharmacie/categories',
          name: 'pharmacie-categories',
          component: () => import('@/views/pharmacie/PharmacieCategoriesView.vue'),
          meta: { module: 'pharmacie', pharmacyCatalog: true, roles: ['ADMIN', 'COMPTABLE', 'GESTIONNAIRE', 'GESTIONNAIRE_PHARMACIE'] },
        },
        {
          path: 'pharmacie/produits',
          name: 'pharmacie-produits',
          component: () => import('@/views/pharmacie/PharmacieProductsView.vue'),
          meta: { module: 'pharmacie' },
        },
        {
          path: 'pharmacie/ventes',
          name: 'pharmacie-ventes',
          component: () => import('@/views/pharmacie/PharmacieSalesView.vue'),
          meta: { module: 'pharmacie' },
        },
        {
          path: 'pharmacie/rapports',
          name: 'pharmacie-rapports',
          component: () => import('@/views/pharmacie/PharmacieReportsView.vue'),
          meta: { module: 'pharmacie', roles: ['ADMIN', 'COMPTABLE', 'GESTIONNAIRE', 'GESTIONNAIRE_PHARMACIE'] },
        },
        {
          path: 'pharmacie/alertes',
          name: 'pharmacie-alertes',
          component: () => import('@/views/pharmacie/PharmacieAlertsView.vue'),
          meta: { module: 'pharmacie' },
        },
        {
          path: 'pharmacie/fournisseurs',
          name: 'pharmacie-fournisseurs',
          component: () => import('@/views/pharmacie/PharmacieSuppliersView.vue'),
          meta: { module: 'pharmacie', pharmacyCatalog: true, roles: ['ADMIN', 'COMPTABLE', 'GESTIONNAIRE', 'GESTIONNAIRE_PHARMACIE'] },
        },
        {
          // Menu « Mouvements » retiré : l'ancienne adresse renvoie vers les produits.
          path: 'pharmacie/mouvements',
          redirect: '/pharmacie/produits',
        },
        {
          path: 'pharmacie/tableau-de-bord',
          name: 'pharmacie-tableau-de-bord',
          component: () => import('@/views/dashboard/PharmacieDashboardView.vue'),
          meta: { module: 'pharmacie', dashboard: true },
        },
        { path: 'logistique', redirect: { name: 'logistique-tableau-de-bord' } },
        {
          path: 'logistique/tableau-de-bord',
          name: 'logistique-tableau-de-bord',
          component: () => import('@/views/dashboard/LogistiqueDashboardView.vue'),
          meta: { module: 'logistique', dashboard: true },
        },
        {
          path: 'logistique/articles',
          name: 'logistique-articles',
          component: () => import('@/views/logistique/LogistiqueArticlesView.vue'),
          meta: { module: 'logistique' },
        },
        {
          path: 'logistique/categories',
          name: 'logistique-categories',
          component: () => import('@/views/logistique/LogistiqueCategoriesView.vue'),
          meta: { module: 'logistique' },
        },
        {
          path: 'logistique/fournisseurs',
          name: 'logistique-fournisseurs',
          component: () => import('@/views/logistique/LogistiqueSuppliersView.vue'),
          meta: { module: 'logistique' },
        },
        {
          path: 'logistique/mouvements',
          name: 'logistique-mouvements',
          component: () => import('@/views/logistique/LogistiqueMovementsView.vue'),
          meta: { module: 'logistique' },
        },
        {
          path: 'logistique/demandes',
          name: 'logistique-demandes',
          component: () => import('@/views/logistique/LogistiqueRequestsView.vue'),
          meta: { module: 'logistique' },
        },
        {
          path: 'logistique/alertes',
          name: 'logistique-alertes',
          component: () => import('@/views/logistique/LogistiqueAlertsView.vue'),
          meta: { module: 'logistique' },
        },
        {
          path: 'logistique/rapports',
          name: 'logistique-rapports',
          component: () => import('@/views/logistique/LogistiqueReportsView.vue'),
          meta: { module: 'logistique' },
        },
        { path: 'factures', redirect: '/comptabilite/factures' },
        { path: 'admin', redirect: '/comptabilite/types-examen/operation' },
        {
          path: 'admin/employes',
          name: 'admin-employes',
          component: () => import('@/views/EmployesView.vue'),
          meta: { module: 'utilisateurs' },
        },
        {
          path: 'admin/utilisateurs',
          name: 'admin-utilisateurs',
          component: () => import('@/views/UtilisateursView.vue'),
          meta: { module: 'user-accounts' },
        },
        {
          path: 'admin/services',
          name: 'admin-services',
          component: () => import('@/views/admin/AdminServicesView.vue'),
          meta: { modules: ['utilisateurs', 'gestionnaire'], uiAction: 'catalog.services' },
        },
        {
          path: 'admin/parametres/clinique',
          name: 'admin-clinic-info',
          component: () => import('@/views/admin/AdminClinicInfoView.vue'),
          meta: { roles: ['ADMIN', 'COMPTABLE'] },
        },
        {
          path: 'admin/depenses',
          name: 'admin-depenses',
          component: () => import('@/views/admin/AdminDepensesView.vue'),
          meta: { module: 'admin', uiAction: 'comptabilite.depenses' },
        },
        {
          path: 'admin/salaires',
          name: 'admin-salaires',
          component: () => import('@/views/admin/AdminSalairesView.vue'),
          meta: { module: 'admin', uiAction: 'comptabilite.salaires' },
        },
        {
          path: 'admin/salaires/historique',
          redirect: { name: 'admin-salaires', query: { tab: 'historique' } },
        },
        { path: 'admin/salaires/fiches', redirect: '/admin/salaires' },
        {
          path: 'gestionnaire/tableau-de-bord',
          redirect: { name: 'dashboard' },
        },
        {
          path: 'gestionnaire/caisse',
          name: 'gestionnaire-caisse',
          component: () => import('@/views/gestionnaire/GestionnaireCaisseView.vue'),
          meta: { module: 'gestionnaire', uiAction: 'comptabilite.decaissement' },
        },
        // Livre-journal supprimé : ancien lien vers le tableau de bord.
        { path: 'gestionnaire/livre-journal', redirect: { name: 'dashboard' } },
        { path: 'gestionnaire/depenses', redirect: '/admin/depenses' },
        { path: 'gestionnaire/depenses/categories', redirect: '/admin/depenses' },
        { path: 'gestionnaire/services', redirect: '/admin/services' },
        { path: 'gestionnaire/personnel', redirect: '/admin/employes' },
        {
          path: 'gestionnaire/salaires',
          redirect: (to) => ({ path: '/admin/salaires', query: to.query }),
        },
        {
          path: 'gestionnaire/salaires/historique',
          redirect: { path: '/admin/salaires', query: { tab: 'historique' } },
        },
        {
          path: 'gestionnaire/finances',
          redirect: '/dashboard',
        },
        { path: 'gestionnaire/supervision', redirect: '/dashboard' },
        { path: 'laboratoire', name: 'laboratoire', component: () => import('@/views/LaboratoireView.vue'), meta: { module: 'laboratoire' } },
        {
          path: 'laboratoire/termines',
          name: 'laboratoire-termines',
          component: () => import('@/views/LaboratoireTerminesView.vue'),
          meta: { module: 'laboratoire' },
        },
        {
          path: 'laboratoire/dossier/:visitId',
          name: 'laboratoire-dossier',
          component: () => import('@/views/LaboratoireDossierView.vue'),
          meta: { module: 'laboratoire' },
        },
        {
          path: 'laboratoire/formulaires',
          name: 'laboratoire-formulaires',
          component: () => import('@/views/LaboratoirePanelsView.vue'),
          meta: { module: 'laboratoire', uiAction: 'lab.result_forms' },
        },
        {
          path: 'laboratoire/stock',
          name: 'laboratoire-stock',
          component: () => import('@/views/LaboratoireStockView.vue'),
          meta: { modules: ['laboratoire', 'gestionnaire'], labStock: true },
        },
        { path: 'laboratoire/tableau-de-bord', redirect: '/laboratoire' },
        {
          path: 'mon-compte',
          name: 'mon-compte',
          component: () => import('@/views/ProfileView.vue'),
          meta: { account: true },
        },
      ],
    },
  ],
})

router.beforeEach(async (to) => {
  const auth = useAuthStore()

  if (to.meta.public) {
    // Ne pas bloquer l’affichage de la connexion sur /auth/me (réseau lent / Tailscale) :
    // LoginView restaure la session en arrière-plan et redirige si elle est encore valide.
    if (auth.user) return getDefaultRoute(auth.user.role)
    return true
  }

  if (!auth.user) {
    await auth.fetchMe()
  }

  if (!auth.user) return '/login'

  if (to.path === '/') {
    return getDefaultRoute(auth.user.role)
  }

  if (to.meta.account) {
    return true
  }

  const allowedRoles = to.meta.roles as string[] | undefined
  if (allowedRoles?.length && !allowedRoles.includes(auth.user.role)) {
    return getDefaultRoute(auth.user.role)
  }

  const modules = (to.meta.modules as string[] | undefined) ?? [
    (to.meta.module as string) ?? 'consultation',
  ]
  // Routes restreintes par rôle explicite : ne pas imposer le module par défaut.
  if (!allowedRoles?.length && !canAccessAnyModule(auth.user.role, modules)) {
    return getDefaultRoute(auth.user.role)
  }

  if (to.meta.labStock && (!canManageLabStock(auth.user.role) || !isUiActionAllowed(auth.user, 'lab.stock'))) {
    return getDefaultRoute(auth.user.role)
  }

  if (
    to.meta.pharmacyCatalog &&
    (!canManagePharmacyCatalog(auth.user.role) || !isUiActionAllowed(auth.user, 'pharmacie.catalog'))
  ) {
    return getDefaultRoute(auth.user.role)
  }

  const uiAction = to.meta.uiAction as string | undefined
  if (uiAction && !isUiActionAllowed(auth.user, uiAction)) {
    return getDefaultRoute(auth.user.role)
  }

  return true
})

router.onError((error, to) => {
  if (isStaleBundleError(error)) void recoverFromStaleBundle(to.fullPath)
})

export default router
