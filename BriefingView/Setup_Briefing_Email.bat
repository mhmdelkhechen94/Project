@echo off
setlocal
title Briefing View - email setup
rem ============================================================================
rem  Run ONCE on the PC that emails the briefing pictures (the "Send from PC" in the
rem  links editor, Email tab). Outlook (desktop app) must be set up on this PC.
rem  It makes the Windows scheduled task "BriefingView Email": every minute it sends
rem  the pictures waiting in sync\mail\outbox through Outlook. No window, no password.
rem    Setup_Briefing_Email.bat          set it up (or again after a change)
rem    Setup_Briefing_Email.bat remove   stop emailing from this PC
rem    Setup_Briefing_Email.bat logs        4.48.0: the NIGHTLY STEP LOGS email, on the manager's PC
rem                                          (task "BriefingView Logs Email": at 00:20 it zips the logs the
rem                                          responsible PCs saved in sync\mail\logs and emails them)
rem    Setup_Briefing_Email.bat logs remove  stop the logs email on this PC
rem ============================================================================
set "HERE=%~dp0"
if "%HERE:~-1%"=="\" set "HERE=%HERE:~0,-1%"

if /i "%~1"=="logs" if /i "%~2"=="remove" (
  schtasks /Delete /TN "BriefingView Logs Email" /F
  echo.
  echo  Done: this PC no longer emails the nightly step logs.
  pause
  exit /b 0
)
if /i "%~1"=="remove" (
  schtasks /Delete /TN "BriefingView Email" /F
  echo.
  echo  Done: this PC no longer emails the briefing pictures.
  pause
  exit /b 0
)

rem A mapped drive letter (for example W:) becomes \\server\share, so the task always finds the files.
set "UHERE="
for /f "usebackq delims=" %%U in (`powershell -NoProfile -Command "$p='%HERE%'; $r=$null; if ($p -match '^[A-Za-z]:') { try { $r=(Get-PSDrive $p.Substring(0,1) -ErrorAction Stop).DisplayRoot } catch {} }; if ($r) { $r.TrimEnd('\') + $p.Substring(2) } else { $p }"`) do set "UHERE=%%U"
if not defined UHERE set "UHERE=%HERE%"

if not exist "%UHERE%\Send_Briefing_Email.ps1" (
  echo  Send_Briefing_Email.ps1 is not next to this file. Run it from the Briefing View folder.
  pause
  exit /b 1
)
if not exist "%UHERE%\sync" (
  echo  The "sync" folder is not in "%UHERE%".
  echo  Connect the sync folder on the Health page of this PC first, then run this again.
  pause
  exit /b 1
)
if not exist "%UHERE%\sync\mail\outbox" mkdir "%UHERE%\sync\mail\outbox"
if not exist "%UHERE%\sync\mail\logs" mkdir "%UHERE%\sync\mail\logs"

rem the small starter goes on this PC (Windows may ask "run this file?" for one started from the network)
set "LOCALDIR=%LOCALAPPDATA%\BriefingView"
if not exist "%LOCALDIR%" mkdir "%LOCALDIR%"
copy /y "%UHERE%\BriefingView_Email_Hidden.vbs" "%LOCALDIR%\" >nul
if errorlevel 1 (
  echo  Could not copy BriefingView_Email_Hidden.vbs to %LOCALDIR%.
  pause
  exit /b 1
)
rem 4.63.0: the script's place is kept in a small file next to the starter, so the task command stays short
rem (Windows refuses a scheduled task command over 261 characters: a long shared-drive path broke it)
> "%LOCALDIR%\BriefingView_Email_Path.txt" echo %UHERE%\Send_Briefing_Email.ps1
if errorlevel 1 (
  echo  Could not write BriefingView_Email_Path.txt in %LOCALDIR%.
  pause
  exit /b 1
)
if /i "%~1"=="logs" goto :logs
schtasks /Create /TN "BriefingView Email" /SC MINUTE /MO 1 /TR "wscript.exe //B \"%LOCALDIR%\BriefingView_Email_Hidden.vbs\"" /F
if errorlevel 1 (
  echo.
  echo  Could not create the scheduled task. Ask IT to allow scheduled tasks for this Windows user.
  pause
  exit /b 1
)
echo.
echo  Scheduled task "BriefingView Email" is ready: it checks every minute.
echo  Keep Outlook open on this PC. The briefing pages chosen in the links editor (Email tab)
echo  must stay open here, with the Health page (sync).
echo.
echo  Send a test email now? Type an email address and press Enter (or just press Enter to skip):
set "TESTTO="
set /p "TESTTO=> "
if defined TESTTO (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%UHERE%\Send_Briefing_Email.ps1" -TestTo "%TESTTO%"
  echo.
  echo  If Outlook showed "A program is trying to send an e-mail", the emails cannot go by themselves:
  echo  ask IT to allow programmatic access in Outlook (File - Options - Trust Center - Programmatic Access^).
)
echo.
pause
exit /b 0

:logs
rem ---- the nightly step logs email (manager's PC). The PC only needs Outlook and the shared drive. ----
schtasks /Create /TN "BriefingView Logs Email" /SC MINUTE /MO 1 /TR "wscript.exe //B \"%LOCALDIR%\BriefingView_Email_Hidden.vbs\" -LogsOnly" /F
if errorlevel 1 (
  echo.
  echo  Could not create the scheduled task. Ask IT to allow scheduled tasks for this Windows user.
  pause
  exit /b 1
)
echo.
echo  Scheduled task "BriefingView Logs Email" is ready.
echo  Every night at 00:20 it emails the step logs that the responsible PCs saved at 00:15.
echo  A night it could not send (PC off, Outlook closed) is sent the next time this PC is on.
echo  Keep Outlook open on this PC. Turn the email ON in the links editor: Email tab, Nightly step logs.
echo.
echo  Send a TEST logs email now? (a responsible PC must have pressed "Save the step log now"
echo  on its Health page first). Type Y and press Enter, or just press Enter to skip:
set "DOTEST="
set /p "DOTEST=> "
if /i "%DOTEST%"=="Y" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%UHERE%\Send_Briefing_Email.ps1" -LogsOnly -LogsNow
)
echo.
pause
exit /b 0
