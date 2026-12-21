@echo off
setlocal EnableExtensions EnableDelayedExpansion
title Briefing View - safe update
rem ==========================================================================
rem  Briefing View safe update (4.63.0)
rem  - Drag a BriefingView_*.zip onto this file, or double-click it to use the
rem    newest BriefingView_*.zip in your Downloads folder.
rem  - Saves a backup of the current code first (folder BriefingView_backups
rem    next to this folder).
rem  - Never touches the sync folder, toters-links.json or this .bat file.
rem  - Copies manifest.json LAST, so PCs only reload when every file is there.
rem  - "Update_BriefingView.bat rollback" puts the last backup back.
rem  - 4.63.0: refuses a broken / empty zip (the main files must be there and
rem    not empty), stops if the backup fails, and if a copy fails halfway it
rem    puts the old files back by itself.
rem ==========================================================================
set "EXT=%~dp0"
if "%EXT:~-1%"=="\" set "EXT=%EXT:~0,-1%"
set "BK=%EXT%\..\BriefingView_backups"

if not exist "%EXT%\manifest.json" (
  echo This file must stay inside the Briefing View extension folder.
  goto :end
)

if /i "%~1"=="rollback" goto rem ---- a copy failed halfway: put the backup back by itself (4.63.0) ----
:undo
echo.
echo  Putting the old files back from %BKDIR% ...
call :restore "%BKDIR%"
if errorlevel 1 (
  echo  Could NOT put every old file back. Run again when the drive is reachable:
  echo     Update_BriefingView.bat rollback
) else (
  echo  Old version back. Nothing changed. Try the update again later.
)
goto :clean

:rollback

set "ZIP=%~1"
if not defined ZIP (
  for /f "delims=" %%F in ('dir /b /a-d /o:-d "%USERPROFILE%\Downloads\BriefingView_*.zip" 2^>nul') do (
    if not defined ZIP set "ZIP=%USERPROFILE%\Downloads\%%F"
  )
)
if not defined ZIP (
  echo No BriefingView zip found. Drag the zip file onto this .bat file.
  goto :end
)
if not exist "%ZIP%" (
  echo Cannot find: %ZIP%
  goto :end
)

echo.
echo  Update from: %ZIP%
echo  Into:        %EXT%
echo.
choice /c YN /m "Continue"
if errorlevel 2 goto :end

set "TMP1=%TEMP%\bxv_update_%RANDOM%%RANDOM%"
mkdir "%TMP1%" >nul 2>&1
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Expand-Archive -LiteralPath $env:ZIP -DestinationPath $env:TMP1 -Force } catch { exit 1 }"
if errorlevel 1 (
  echo Could not open the zip file. Is it complete? Download it again.
  goto :clean
)

rem The zip may hold the files directly or inside a folder (e.g. BriefingView\):
rem use the folder that has manifest.json
set "SRC=%TMP1%"
if not exist "%SRC%\manifest.json" (
  for /d %%D in ("%TMP1%\*") do if exist "%%D\manifest.json" set "SRC=%%D"
)
rem 4.63.0: the main files must all be there and not empty (a cut download has
rem missing or 0-byte files). Before, a zip with nothing in it still passed.
set "BAD="
for %%R in (manifest.json background.js briefing.js log.js sync.js sync.html) do (
  if not exist "%SRC%\%%R" (
    set "BAD=!BAD! %%R"
  ) else (
    for %%Z in ("%SRC%\%%R") do if %%~zZ EQU 0 set "BAD=!BAD! %%R(empty)"
  )
)
if defined BAD (
  echo The zip is broken or incomplete. Missing or empty:!BAD!
  echo Nothing changed. Download the zip again.
  goto :clean
)
findstr /c:"\"version\"" "%SRC%\manifest.json" >nul
if errorlevel 1 (
  echo The manifest.json in the zip has no version. Nothing changed. Download the zip again.
  goto :clean
)

rem ---- backup of the current code ----
for /f "tokens=2 delims=:, " %%V in ('findstr /c:"\"version\"" "%EXT%\manifest.json"') do set "OLDV=%%~V"
for /f %%T in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd_HHmm"') do set "STAMP=%%T"
set "BKDIR=%BK%\v%OLDV%_%STAMP%"
mkdir "%BKDIR%" >nul 2>&1
for %%E in (js html css json png ps1 vbs) do (
  for %%F in ("%EXT%\*.%%E") do (
    if /i not "%%~nxF"=="toters-links.json" copy /y "%%F" "%BKDIR%\" >nul
  )
)
for /d %%D in ("%EXT%\*") do (
  if /i not "%%~nxD"=="sync" xcopy /e /i /y /q "%%D" "%BKDIR%\%%~nxD" >nul
)
rem 4.63.0: no update without a good backup
if not exist "%BKDIR%\manifest.json" (
  echo  The backup could not be saved in %BK%
  echo  Nothing changed. Is the shared drive reachable / not full?
  goto :clean
)
if not exist "%BKDIR%\background.js" (
  echo  The backup could not be saved in %BK%
  echo  Nothing changed. Is the shared drive reachable / not full?
  goto :clean
)
echo  Backup saved: %BKDIR%

rem ---- copy everything except manifest, links, sync, this .bat ----
set /a COPIED=0
set "HASMAN="
for %%F in ("%SRC%\*.*") do (
  set "N=%%~nxF"
  if /i "!N!"=="manifest.json" (
    set "HASMAN=1"
  ) else if /i "!N!"=="toters-links.json" (
    echo  Skipped !N! ^(the links file is never replaced by an update^)
  ) else if /i "!N!"=="Update_BriefingView.bat" (
    rem cannot replace itself while running
  ) else if /i "!N:~0,19!"=="Toters_Links_Editor" (
    echo  Skipped !N! ^(the links editor: put it where you keep the editor^)
  ) else (
    copy /y "%%F" "%EXT%\" >nul
    if errorlevel 1 (
      echo  FAILED to copy !N! - is the shared drive reachable? Nothing else will be copied.
      goto :undo
    )
    set /a COPIED+=1
    echo  Copied !N!
  )
)
for /d %%D in ("%SRC%\*") do (
  if /i not "%%~nxD"=="sync" (
    xcopy /e /i /y /q "%%D" "%EXT%\%%~nxD" >nul
    if errorlevel 1 (
      echo  FAILED to copy folder %%~nxD. Nothing else will be copied.
      goto :undo
    )
    echo  Copied folder %%~nxD
  )
)

rem ---- manifest last ----
if defined HASMAN (
  copy /y "%SRC%\manifest.json" "%EXT%\manifest.json" >nul
  if errorlevel 1 (
    echo  FAILED to copy manifest.json.
    goto :undo
  )
  for /f "tokens=2 delims=:, " %%V in ('findstr /c:"\"version\"" "%EXT%\manifest.json"') do set "NEWV=%%~V"
  echo.
  echo  Done: !COPIED! file^(s^) + manifest. Version %OLDV% -^> !NEWV!
  echo  Every PC reloads by itself within about a minute.
) else (
  echo.
  echo  Done: !COPIED! file^(s^). The zip had no manifest.json, so the version did not change:
  echo  PCs will NOT reload by themselves. Reload the extension in chrome://extensions on each PC.
)
goto :clean

:rollback
set "LAST="
for /f "delims=" %%D in ('dir /b /ad /o:-d "%BK%" 2^>nul') do if not defined LAST set "LAST=%BK%\%%D"
if not defined LAST (
  echo No backup found in %BK%
  goto :end
)
echo  Put back: %LAST%
choice /c YN /m "Continue"
if errorlevel 2 goto :end
call :restore "%LAST%"
if errorlevel 1 (
  echo  Some files could NOT be put back. Is the shared drive reachable? Run rollback again.
) else (
  echo  Done. Every PC goes back to the old version within about a minute.
)
goto :end

rem ---- copy a backup folder back: files, folders, manifest last ----
rem  errorlevel 1 = something failed
:restore
set "RFAIL="
for %%F in ("%~1\*.*") do (
  if /i not "%%~nxF"=="manifest.json" (
    copy /y "%%F" "%EXT%\" >nul
    if errorlevel 1 set "RFAIL=1"
  )
)
for /d %%D in ("%~1\*") do (
  xcopy /e /i /y /q "%%D" "%EXT%\%%~nxD" >nul
  if errorlevel 1 set "RFAIL=1"
)
copy /y "%~1\manifest.json" "%EXT%\manifest.json" >nul
if errorlevel 1 set "RFAIL=1"
if defined RFAIL exit /b 1
exit /b 0

:clean
if defined TMP1 rd /s /q "%TMP1%" >nul 2>&1

:end
echo.
pause
endlocal
