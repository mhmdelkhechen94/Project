' Briefing View - starts Send_Briefing_Email.ps1 with no window at all.
' Used by the scheduled tasks "BriefingView Email" and "BriefingView Logs Email" (made by Setup_Briefing_Email.bat).
' Setup copies this file to this PC (no "run this file?" warning from the network) and gives it the
' script's place on the shared drive: wscript.exe //B BriefingView_Email_Hidden.vbs [-LogsOnly]
Option Explicit
' 4.63.0: the task now passes only [-LogsOnly]; the script's place is read from BriefingView_Email_Path.txt
' (written by the setup next to this file). Old tasks that still pass the path first keep working.
Dim fso, sh, ps1, extra, i, a, f, pathFile
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
ps1 = ""
extra = ""
For i = 0 To WScript.Arguments.Count - 1
  a = WScript.Arguments(i)
  If LCase(a) = "-logsonly" Then
    extra = " -LogsOnly"
  ElseIf Left(a, 1) <> "-" And ps1 = "" Then
    ps1 = a
  End If
Next
If ps1 = "" Then
  pathFile = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "BriefingView_Email_Path.txt")
  If fso.FileExists(pathFile) Then
    Set f = fso.OpenTextFile(pathFile, 1)
    If Not f.AtEndOfStream Then ps1 = Trim(f.ReadLine)
    f.Close
  End If
End If
If ps1 = "" Then ps1 = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "Send_Briefing_Email.ps1")
If fso.FileExists(ps1) Then
  sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & ps1 & """" & extra, 0, False
End If
