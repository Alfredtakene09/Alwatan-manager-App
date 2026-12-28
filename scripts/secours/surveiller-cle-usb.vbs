' Surveillance de la cle USB Alwatan, sans fenetre (tache planifiee).
Set objShell = CreateObject("WScript.Shell")
Set objFSO = CreateObject("Scripting.FileSystemObject")
strPs1 = objFSO.GetParentFolderName(WScript.ScriptFullName) & "\recuperer-cle-usb.ps1"
objShell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -Sta -WindowStyle Hidden -File """ & strPs1 & """", 0, True
