' Launches scripts\run-maintenance.cmd hidden and waits for it to finish,
' so Task Scheduler shows "Naat Maintenance" as Running for the whole phase.
Option Explicit

Dim fso, sh, root, code
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))

Set sh = CreateObject("WScript.Shell")
code = sh.Run("""" & root & "\scripts\run-maintenance.cmd""", 0, True)
WScript.Quit code
