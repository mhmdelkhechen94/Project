' Briefing View - starts Send_Briefing_Email.ps1 with no window at all.
' Used by the scheduled tasks "BriefingView Email" and "BriefingView Logs Email" (made by Setup_Briefing_Email.bat).
' Setup copies this file to this PC (no "run this file?" warning from the network) and gives it the
' script's place on the shared drive: wscript.exe //B BriefingView_Email_Hidden.vbs "<...>\Send_Briefing_Email.ps1" [-LogsOnly]
Option Explicit
Dim fso, sh, ps1, extra, i
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
If WScript.Arguments.Count > 0 Then
  ps1 = WScript.Arguments(0)
Else
  ps1 = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "Send_Briefing_Email.ps1")
End If
' 4.48.0: only -LogsOnly is passed on (the nightly step logs task on the manager's PC)
extra = ""
For i = 1 To WScript.Arguments.Count - 1
  If LCase(WScript.Arguments(i)) = "-logsonly" Then extra = " -LogsOnly"
Next
If fso.FileExists(ps1) Then
  sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & ps1 & """" & extra, 0, False
End If
