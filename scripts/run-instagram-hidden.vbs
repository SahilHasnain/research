' Launches scripts\run-instagram.cmd hidden and waits for it to finish,
' so Task Scheduler shows "Naat Instagram Upload" as Running for the whole post.
Option Explicit

Dim fso, sh, root, code
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))

Set sh = CreateObject("WScript.Shell")
code = sh.Run("""" & root & "\scripts\run-instagram.cmd""", 0, True)
WScript.Quit code
