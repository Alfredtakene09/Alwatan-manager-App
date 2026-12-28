# Serveur de secours Alwatan

Deux PC, **la même adresse fixe 192.168.1.175**, une seule clé USB.

> **Ne jamais brancher les deux PC au réseau en même temps** : même adresse = panne pour tout le monde.

## Installation (une fois, sur CHAQUE PC)

1. Même version de l'application sur les deux PC.
2. Double-clic sur `scripts\secours\installer-secours.cmd`.
3. Redémarrer l'application avec le raccourci « Alwatan Manager (Serveur) ».

La clé doit contenir le dossier `Sauvegarde auto App alwatan` à sa racine (sa lettre n'a pas d'importance)
et avoir environ 5 Go libres : 1 sauvegarde par heure, conservée 7 jours.

## Changement prévu : aucune perte

1. Sur le PC en service : double-clic sur `preparer-bascule.cmd`, attendre **OK**.
2. Éjecter la clé, éteindre le PC, débrancher son câble réseau.
3. Sur l'autre PC : brancher le câble réseau et la clé, l'allumer et ouvrir la session Windows.
4. Les données sont récupérées en 2 à 4 minutes. Vérifier la dernière facture avant de reprendre le travail.

Le retour vers le premier PC se fait exactement de la même façon.

## Panne brutale

1. Débrancher le câble réseau du PC en panne et prendre la clé.
2. Suivre les étapes 3 et 4 ci-dessus.

Ce qui a été saisi depuis la dernière sauvegarde (jusqu'à 1 heure) n'est pas sur la clé : cela reste
sur le PC en panne. Au retour sur ce PC, un **conflit** sera donc signalé s'il avait de telles saisies.

## Conflit

Message : « La clé USB et ce PC contiennent chacun des saisies différentes ». Rien n'a été modifié.
Les saisies ne peuvent pas être fusionnées automatiquement. Noter d'abord les saisies présentes
seulement sur ce PC, puis choisir, dans PowerShell, depuis le dossier de l'application :

Prendre les données de la clé (puis ressaisir ce qui manque) :

```powershell
.\scripts\secours\recuperer-cle-usb.ps1 -Forcer
```

Garder les données de ce PC :

```powershell
.\scripts\secours\recuperer-cle-usb.ps1 -Ignorer
```

Avec `-Forcer`, l'ancienne base reste dans PostgreSQL sous le nom `alwatan_avant_DATE_HEURE`
(les 3 dernières sont gardées). Tant que le conflit n'est pas réglé, les sauvegardes de ce PC vont sur
la clé dans `a-verifier\NOM-DU-PC`, sans toucher à celles de l'autre PC.

## Vérifier

- Journal : `runtime\logs\secours.log`
- Voir la décision sans rien changer : `.\scripts\secours\recuperer-cle-usb.ps1 -Verifier`
