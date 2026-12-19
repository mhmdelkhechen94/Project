# Briefing View - email the briefing pictures through the Outlook desktop app on this PC.
#
# Run every minute by the scheduled task "BriefingView Email" (made by Setup_Briefing_Email.bat).
# The briefing pages of this PC save their pictures in  sync\mail\outbox\<day>_<time>\  (with request.json).
# For each finished folder: one email (To / CC / subject from the links editor, Email tab) with every
# picture shown in the email and attached, sent by the Outlook that is open on this PC. Then the folder
# moves to sync\mail\sent (or sync\mail\failed). What happened: sync\mail\status.json and mail_log.txt.
#
# Nothing else is contacted: no password is stored, no server is used except Outlook's own mailbox.
#
#   -MailFolder  the sync\mail folder (default: sync\mail next to this script)
#   -TestTo      send one test email to this address now, then stop
#   -LogsOnly    4.48.0: only the nightly step logs email (task "BriefingView Logs Email", on the manager's PC).
#                Each responsible PC saves its log in sync\mail\logs\<night>\ at 00:15; from 00:20 this zips the
#                night's logs and emails them (settings: links editor, Email tab, "Nightly step logs").
#                A night not sent yet (PC off, Outlook closed) is sent the next time it runs (last 7 nights).
#   -LogsNow     with -LogsOnly: a TEST - email the newest night's logs at once (any time), without marking it sent

param(
  [string]$MailFolder = '',
  [string]$TestTo = '',
  [switch]$LogsOnly,
  [switch]$LogsNow
)

$ErrorActionPreference = 'Stop'
if (-not $MailFolder) { $MailFolder = Join-Path (Join-Path $PSScriptRoot 'sync') 'mail' }
$outbox     = Join-Path $MailFolder 'outbox'
$sentDir    = Join-Path $MailFolder 'sent'
$failDir    = Join-Path $MailFolder 'failed'
$statusFile = Join-Path $MailFolder 'status.json'
$logFile    = Join-Path $MailFolder 'mail_log.txt'
$WAIT_MIN   = 5      # wait up to 5 min for every chosen briefing page to give its picture
$MAX_AGE    = 360    # never send a picture older than 6 hours
$MAX_TRIES  = 3
$PAGE_ORDER = @('rd', 'dd', 'bt', 'btb')
$PAGE_NAMES = @{ rd = 'Roadster (RD)'; dd = 'Deek Duke (DD)'; bt = 'Bartartine (BT)'; btb = 'Bartartine bakery and pastry' }
$UTF8 = New-Object System.Text.UTF8Encoding($false)

function NowMs { [int64](([DateTime]::UtcNow - (New-Object DateTime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc))).TotalMilliseconds) }
function Log([string]$t) {
  try { [IO.File]::AppendAllText($logFile, (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $t + "`r`n", $UTF8) } catch {}
}
function ReadJson([string]$path) {
  $t = [IO.File]::ReadAllText($path, $UTF8)
  if ($t.Length -gt 0 -and $t[0] -eq [char]0xFEFF) { $t = $t.Substring(1) }
  return ($t | ConvertFrom-Json)
}
function WriteStatus([hashtable]$changes) {
  $h = @{}
  try {
    if (Test-Path -LiteralPath $statusFile) {
      $s = ReadJson $statusFile
      if ($s) { $s.PSObject.Properties | ForEach-Object { $h[$_.Name] = $_.Value } }
    }
  } catch {}
  foreach ($k in $changes.Keys) { $h[$k] = $changes[$k] }
  $h['at'] = NowMs
  $h['pc'] = $env:COMPUTERNAME
  try { [IO.File]::WriteAllText($statusFile, ($h | ConvertTo-Json -Depth 4), $UTF8) } catch {}
}
function HtmlEnc([string]$s) { return [System.Net.WebUtility]::HtmlEncode($s) }
function CleanList([string]$s) {
  if (-not $s) { return '' }
  return ((($s -split '[,;]') | ForEach-Object { $_.Trim() } | Where-Object { $_ }) -join '; ')
}
function PngWidth([string]$path) {
  try {
    $fs = [IO.File]::OpenRead($path); $b = New-Object byte[] 24; [void]$fs.Read($b, 0, 24); $fs.Close()
    return ([int]$b[16] -shl 24) -bor ([int]$b[17] -shl 16) -bor ([int]$b[18] -shl 8) -bor [int]$b[19]
  } catch { return 0 }
}
function MoveTo($dirItem, [string]$target, [string]$why) {
  if (-not (Test-Path -LiteralPath $target)) { New-Item -ItemType Directory -Path $target | Out-Null }
  if ($why) { try { [IO.File]::WriteAllText((Join-Path $dirItem.FullName 'result.txt'), $why, $UTF8) } catch {} }
  $dest = Join-Path $target $dirItem.Name
  if (Test-Path -LiteralPath $dest) { $dest = $dest + '_' + (Get-Date -Format 'HHmmss') }
  Move-Item -LiteralPath $dirItem.FullName -Destination $dest
}
function GetOutlook {
  try { return [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') } catch {}
  return (New-Object -ComObject Outlook.Application)
}
# pictures: array of @{ path; cid; name; width }
function SendMail([string]$to, [string]$cc, [string]$subject, [string]$intro, $pictures, [string]$note) {
  $ol = GetOutlook
  $m = $ol.CreateItem(0)
  $m.To = $to
  if ($cc) { $m.CC = $cc }
  $m.Subject = $subject
  $inline = $true
  foreach ($p in $pictures) {
    $att = $m.Attachments.Add($p.path)
    try { $att.PropertyAccessor.SetProperty('http://schemas.microsoft.com/mapi/proptag/0x3712001F', $p.cid) } catch { $inline = $false }
  }
  $font = "font-family:'Segoe UI',Arial,sans-serif;"
  $html = '<div style="' + $font + 'font-size:14px;color:#1f2937">'
  # the text from the links editor (Email text): an empty line starts a new paragraph, a line break stays a line break
  foreach ($para in ($intro -split '(\r?\n){2,}')) {
    if ($para -match '^\s*$') { continue }
    $lines = ($para.Trim() -split '\r?\n' | ForEach-Object { HtmlEnc $_ }) -join '<br>'
    $html += '<p style="margin:0 0 12px">' + $lines + '</p>'
  }
  if ($note) { $html += '<p style="margin:0 0 10px;color:#b45309">' + (HtmlEnc $note) + '</p>' }
  foreach ($p in $pictures) {
    $html += '<p style="margin:16px 0 6px;font-weight:bold">' + (HtmlEnc $p.name) + '</p>'
    if ($inline) {
      $w = [int]($p.width / 2); if ($w -le 0 -or $w -gt 1400) { $w = 1000 }
      $html += '<img src="cid:' + $p.cid + '" width="' + $w + '" style="border:1px solid #e5e7eb" alt="' + (HtmlEnc $p.name) + '">'
    }
  }
  if (-not $inline) { $html += '<p style="color:#6b7280">The pictures are attached.</p>' }
  $html += '</div>'
  $m.HTMLBody = $html
  $m.Send()
  try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($m) } catch {}
}

function ProcessSlot($d) {
  $reqPath = Join-Path $d.FullName 'request.json'
  $ageDir = ((Get-Date) - $d.CreationTime).TotalMinutes
  if (-not (Test-Path -LiteralPath $reqPath)) {
    if ($ageDir -gt 60) { MoveTo $d $failDir 'no request.json'; Log ($d.Name + ': no request.json, moved to failed') }
    return
  }
  $req = ReadJson $reqPath
  $created = [int64]$req.created
  $ageMin = ((NowMs) - $created) / 60000.0
  $files = @{}
  if ($req.files) { $req.files.PSObject.Properties | ForEach-Object { $files[$_.Name] = [string]$_.Value } }
  $pictures = @()
  foreach ($pg in $PAGE_ORDER) {
    if ($files.ContainsKey($pg)) {
      $path = Join-Path $d.FullName $files[$pg]
      if (Test-Path -LiteralPath $path) {
        $pictures += @{ path = $path; cid = ('briefing_' + $pg + '.png'); name = $PAGE_NAMES[$pg]; width = (PngWidth $path); page = $pg }
      }
    }
  }
  $expected = @()
  if ($req.expected) { $expected = @($req.expected) }
  $missing = @()
  foreach ($e in $expected) { if (-not ($pictures | Where-Object { $_.page -eq $e })) { $missing += $e } }

  if ($pictures.Count -eq 0) {
    if ($ageMin -gt 60) { MoveTo $d $failDir 'no picture arrived'; Log ($d.Name + ': no picture, moved to failed') }
    return
  }
  if ($missing.Count -gt 0 -and $ageMin -lt $WAIT_MIN) { return }          # the other pages may still come
  if ($ageMin -gt $MAX_AGE) {
    MoveTo $d $failDir 'too old: not sent (older than 6 hours)'
    Log ($d.Name + ': older than 6 hours, not sent')
    WriteStatus @{ lastError = ($d.Name + ' was not sent in time (Outlook or this script was not running)'); lastErrorAt = (NowMs) }
    return
  }
  $to = CleanList ([string]$req.to)
  if (-not $to) { MoveTo $d $failDir 'no To address'; Log ($d.Name + ': no To address'); return }
  $cc = CleanList ([string]$req.cc)

  $day = ''
  try { $day = ([datetime]::ParseExact($d.Name.Substring(0, 10), 'yyyy-MM-dd', $null)).ToString('d MMM yyyy', [Globalization.CultureInfo]::InvariantCulture) } catch { $day = (Get-Date).ToString('d MMM yyyy', [Globalization.CultureInfo]::InvariantCulture) }
  $time = [string]$req.time
  $names = ($pictures | ForEach-Object { $_.name }) -join ', '
  $subject = [string]$req.subject
  if (-not $subject.Trim()) { $subject = 'Briefing picture - {date} {time}' }
  $subject = $subject.Replace('{date}', $day).Replace('{time}', $time).Replace('{brands}', $names)
  $intro = [string]$req.body
  if (-not $intro.Trim()) { $intro = 'Please find below the briefing as of {time}, {date}.' }
  $intro = $intro.Replace('{date}', $day).Replace('{time}', $time).Replace('{brands}', $names)
  $note = ''
  if ($missing.Count -gt 0) {
    $note = 'Not included: ' + (($missing | ForEach-Object { $PAGE_NAMES[$_] }) -join ', ') + ' (that briefing page was not open or not ready on the email PC).'
  }

  $triesFile = Join-Path $d.FullName 'tries.txt'
  $tries = 0
  if (Test-Path -LiteralPath $triesFile) { try { $tries = [int]([IO.File]::ReadAllText($triesFile)) } catch { $tries = 0 } }
  try {
    SendMail $to $cc $subject $intro $pictures $note
    MoveTo $d $sentDir ('sent ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' to ' + $to)
    Log ($d.Name + ': sent to ' + $to + ' (' + $names + ')')
    WriteStatus @{ lastSentAt = (NowMs); lastSentSlot = ($day + ' ' + $time); lastSentTo = $to }
  } catch {
    $err = $_.Exception.Message
    $tries++
    try { [IO.File]::WriteAllText($triesFile, [string]$tries, $UTF8) } catch {}
    Log ($d.Name + ': FAILED try ' + $tries + ': ' + $err)
    WriteStatus @{ lastError = ('Outlook: ' + $err); lastErrorAt = (NowMs) }
    if ($tries -ge $MAX_TRIES) { MoveTo $d $failDir ('failed 3 times: ' + $err) }
  }
}


# ======================= Nightly step logs (4.48.0) =======================
$LOGS_DUE_MIN   = 20     # 00:20
$LOGS_WAIT_MIN  = 10     # a responsible PC missing at 00:20: wait until 00:30 for it
$LOGS_DAYS      = 7      # older nights not sent yet are skipped
function LinksPiece([string]$name, [string]$pattern) {
  # read only one small part of toters-links.json (the whole file can be too big for PowerShell 5's JSON reader)
  $lf = Join-Path $PSScriptRoot 'toters-links.json'
  if (-not (Test-Path -LiteralPath $lf)) { return $null }
  $t = [IO.File]::ReadAllText($lf, $UTF8)
  $m = [regex]::Match($t, '"' + $name + '"\s*:\s*(' + $pattern + ')')
  if (-not $m.Success) { return $null }
  try { return ($m.Groups[1].Value | ConvertFrom-Json) } catch { return $null }
}
function LogsSettings {
  $c = LinksPiece 'logEmail' '\{[^{}]*\}'
  if (-not $c -or $c.enabled -ne $true) { return $null }
  $to = CleanList ([string]$c.to)
  if (-not $to) { return $null }
  $times = @(@($c.times) | Where-Object { [string]$_ -match '^\d{2}:\d{2}$' } | ForEach-Object { [string]$_ })
  if ($times.Count -eq 0) { $times = @('00:20') }
  return @{ to = $to; cc = (CleanList ([string]$c.cc)); times = $times }
}
function ResponsibleCodes {
  $r = LinksPiece 'responsible' '\[[^\]]*\]'
  $out = @()
  foreach ($x in @($r)) {
    if ($null -eq $x) { continue }
    $code = if ($x -is [string]) { $x } else { [string]$x.code }
    $name = if ($x -is [string]) { '' } else { [string]$x.name }
    $code = $code.Trim().ToUpper()
    if ($code) { $out += @{ code = $code; name = $name } }
  }
  return $out
}
function SendLogsMail([string]$to, [string]$cc, [string]$subject, [string]$html, [string]$zip) {
  $ol = GetOutlook
  $m = $ol.CreateItem(0)
  $m.To = $to
  if ($cc) { $m.CC = $cc }
  $m.Subject = $subject
  if ($zip) { [void]$m.Attachments.Add($zip) }
  $m.HTMLBody = $html
  $m.Send()
  try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($m) } catch {}
}
# 4.48.2: every run writes WHY it did / did not send (sync\mail\logs_status.json: lastRunAt, state)
$script:logsState = ''
function LogsSay([string]$t) { if (-not $script:logsState) { $script:logsState = $t } }
function ProcessLogs {
  $lf = Join-Path $PSScriptRoot 'toters-links.json'
  if (-not (Test-Path -LiteralPath $lf)) { LogsSay ('toters-links.json not found next to the script: ' + $lf); return }
  $cfg = LogsSettings
  if (-not $cfg) {                                                        # switched off in the links editor
    LogsSay 'OFF or no To address in the links editor (Email > Nightly step logs), or the editor was not saved'
    if ($LogsNow) { Write-Host 'The nightly logs email is OFF or has no To address: links editor > Email > Nightly step logs, then Save.' }
    return
  }
  $logsDir = Join-Path $MailFolder 'logs'
  if (-not (Test-Path -LiteralPath $logsDir)) { New-Item -ItemType Directory -Path $logsDir -Force | Out-Null }
  $now = Get-Date
  $resp = @(ResponsibleCodes)
  # 4.49.0: every time in the editor (default 00:20) gets a folder <date>_<HHmm> when it comes, even when no PC
  # saved anything (so "nothing arrived" is emailed too). Only within 2 h of the time: a time added later is not back-sent.
  foreach ($t in $cfg.times) {
    foreach ($dd in @(-1, 0)) {
      $send = $now.Date.AddDays($dd).AddHours([int]$t.Substring(0, 2)).AddMinutes([int]$t.Substring(3, 2))
      if ($now -ge $send -and $now -lt $send.AddHours(2)) {
        $ln = Join-Path $logsDir ($send.ToString('yyyy-MM-dd') + '_' + $t.Replace(':', ''))
        if (-not (Test-Path -LiteralPath $ln)) { New-Item -ItemType Directory -Path $ln -Force | Out-Null }
      }
    }
  }
  $folders = @(Get-ChildItem -LiteralPath $logsDir -Directory | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}(_\d{4})?$' } | Sort-Object Name)
  if ($LogsNow) {                                                         # test: the newest night that has a log
    $folders = @($folders | Where-Object { @(Get-ChildItem -LiteralPath $_.FullName -File -Filter '*.json').Count -gt 0 } | Select-Object -Last 1)
    if ($folders.Count -eq 0) { Write-Host 'No log saved yet. On a responsible PC press "Save the step log now" on the Health page, then try again.'; return }
  }
  $folders | ForEach-Object {
    $d = $_
    try {
      if (-not $LogsNow -and (Test-Path -LiteralPath (Join-Path $d.FullName 'sent.txt'))) { return }
      if ($d.Name.Length -gt 10) {                                        # 4.49.0 <date>_<HHmm>: sent at that time
        $night = [datetime]::ParseExact($d.Name, 'yyyy-MM-dd_HHmm', $null); $due = $night
      } else {                                                            # 4.48 folders: the night before 00:20
        $night = [datetime]::ParseExact($d.Name, 'yyyy-MM-dd', $null); $due = $night.AddDays(1).AddMinutes($LOGS_DUE_MIN)
      }
      if ($LogsNow) { $due = $now.AddMinutes(-$LOGS_WAIT_MIN - 1) }
      if ($now -lt $due) { LogsSay ('night ' + $d.Name + ': not due yet (due ' + $due.ToString('dd MMM HH:mm') + ')'); return }
      if ($night -lt $now.Date.AddDays(-$LOGS_DAYS)) {
        [IO.File]::WriteAllText((Join-Path $d.FullName 'sent.txt'), 'skipped: older than ' + $LOGS_DAYS + ' days', $UTF8); return
      }
      $logs = @(Get-ChildItem -LiteralPath $d.FullName -File -Filter '*.json' | Where-Object { $_.Name -notmatch '_summary\.json$' })
      $have = @($logs | ForEach-Object { $_.BaseName.ToUpper() })
      $missing = @($resp | Where-Object { $have -notcontains $_.code })
      if ($missing.Count -gt 0 -and $now -lt $due.AddMinutes($LOGS_WAIT_MIN)) {   # a PC may still be saving
        LogsSay ('night ' + $d.Name + ': waiting until ' + $due.AddMinutes($LOGS_WAIT_MIN).ToString('HH:mm') + ' for ' + (($missing | ForEach-Object { $_.code }) -join ', ')); return }
      # one sender only, even if this runs on two PCs
      $lock = Join-Path $d.FullName 'sending.lock'
      if (Test-Path -LiteralPath $lock) {
        if (((Get-Date) - (Get-Item -LiteralPath $lock).LastWriteTime).TotalMinutes -lt 15) { LogsSay ('night ' + $d.Name + ': another PC is sending it (sending.lock)'); return }
        Remove-Item -LiteralPath $lock -Force
      }
      try { $fs = [IO.File]::Open($lock, 'CreateNew', 'Write'); $fs.Close() } catch { return }
      try {
        $nightText = if ($d.Name.Length -gt 10) { $night.ToString('ddd d MMM yyyy HH:mm', [Globalization.CultureInfo]::InvariantCulture) } else { $night.ToString('ddd d MMM yyyy', [Globalization.CultureInfo]::InvariantCulture) }
        # summaries (small files) -> the email text
        $rows = ''; $totalProblems = 0; $versions = @{}
        foreach ($f in $logs) {
          $sumPath = Join-Path $d.FullName ($f.BaseName + '_summary.json')
          $sm = $null; try { if (Test-Path -LiteralPath $sumPath) { $sm = ReadJson $sumPath } } catch {}
          $code = $f.BaseName.ToUpper()
          $nm = ($resp | Where-Object { $_.code -eq $code } | Select-Object -First 1)
          $label = $code; if ($sm -and $sm.name) { $label = $code + ' - ' + $sm.name } elseif ($nm -and $nm.name) { $label = $code + ' - ' + $nm.name }
          $ver = if ($sm) { [string]$sm.version } else { '?' }
          $versions[$ver] = 1
          $done = ''; $probs = ''; $np = 0
          if ($sm -and $sm.done) { $done = (($sm.done.PSObject.Properties | ForEach-Object { $_.Name + ' ' + $_.Value }) -join ', ') }
          if ($sm -and $sm.problems) {
            $list = @($sm.problems.PSObject.Properties | Sort-Object { -[int]$_.Value })
            foreach ($p in $list) {
              $np += [int]$p.Value
              $ex = ''; if ($sm.examples -and $sm.examples.($p.Name)) { $ex = ' <span style="color:#6b7280">&mdash; first: ' + (HtmlEnc ([string]$sm.examples.($p.Name))) + '</span>' }
              $probs += '<div><b>' + (HtmlEnc $p.Name) + '</b> x ' + $p.Value + $ex + '</div>'
            }
          }
          $totalProblems += $np
          if (-not $probs) { $probs = '<span style="color:#15803d">none</span>' }
          $lines = if ($sm) { [string]$sm.lines } else { '?' }
          $rows += '<tr><td style="padding:6px 10px;border-top:1px solid #e5e7eb;vertical-align:top"><b>' + (HtmlEnc $label) + '</b><br><small>v' + (HtmlEnc $ver) + ' - ' + $lines + ' lines</small></td>' +
                   '<td style="padding:6px 10px;border-top:1px solid #e5e7eb;vertical-align:top"><small>' + (HtmlEnc $done) + '</small></td>' +
                   '<td style="padding:6px 10px;border-top:1px solid #e5e7eb;vertical-align:top">' + $probs + '</td></tr>'
        }
        $font = "font-family:'Segoe UI',Arial,sans-serif;"
        $html = '<div style="' + $font + 'font-size:14px;color:#1f2937">'
        $html += '<p style="margin:0 0 10px">Briefing View step logs for <b>' + (HtmlEnc $nightText) + '</b> (last 26 hours of each PC), attached as one zip.</p>'
        if ($missing.Count -gt 0) {
          $html += '<p style="margin:0 0 10px;color:#b91c1c"><b>No log from:</b> ' + (HtmlEnc ((($missing | ForEach-Object { if ($_.name) { $_.code + ' (' + $_.name + ')' } else { $_.code } }) -join ', '))) +
                   '. That PC was off, or its Health page (sync) was closed or not connected.</p>'
        }
        if ($versions.Keys.Count -gt 1) { $html += '<p style="margin:0 0 10px;color:#b45309"><b>Different versions:</b> ' + (HtmlEnc (($versions.Keys | Sort-Object) -join ', ')) + '. Update every PC.</p>' }
        if ($logs.Count -gt 0) {
          $html += '<table style="border-collapse:collapse;font-size:13px"><tr style="background:#f3f4f6"><th style="padding:6px 10px;text-align:left">PC</th><th style="padding:6px 10px;text-align:left">Work done</th><th style="padding:6px 10px;text-align:left">Problems</th></tr>' + $rows + '</table>'
        } else {
          $html += '<p style="color:#b91c1c"><b>No PC saved its log for this night.</b> Check that the Health page (sync) is open and connected on the responsible PCs.</p>'
        }
        $html += '</div>'
        $subjectPre = 'Briefing View logs - ' + $nightText
        $zip = ''
        if ($logs.Count -gt 0) {
          $zip = Join-Path $env:TEMP ('BriefingView_logs_' + $d.Name + '.zip')
          if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
          # 4.49.1: everything in the zip - each PC's log, its summary, and the email text as Summary.html
          $sumHtml = Join-Path $env:TEMP ('BriefingView_Summary_' + $d.Name + '.html')
          [IO.File]::WriteAllText($sumHtml, '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + (HtmlEnc $subjectPre) + '</title></head><body>' + $html + '</body></html>', $UTF8)
          $stage = Join-Path $env:TEMP ('BriefingView_zip_' + $d.Name)
          if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
          New-Item -ItemType Directory -Path $stage -Force | Out-Null
          Get-ChildItem -LiteralPath $d.FullName -File -Filter '*.json' | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $stage }
          Copy-Item -LiteralPath $sumHtml -Destination (Join-Path $stage 'Summary.html')
          Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal
          try { Remove-Item -LiteralPath $stage -Recurse -Force; Remove-Item -LiteralPath $sumHtml -Force } catch {}
        }
        $flag = if ($missing.Count -gt 0 -or $logs.Count -eq 0) { ' - [!] missing PCs' } elseif ($totalProblems -gt 0) { ' - ' + $totalProblems + ' problems' } else { ' - all OK' }
        $subject = 'Briefing View logs - ' + $nightText + $flag
        if ($LogsNow) { $subject = 'TEST - ' + $subject }
        SendLogsMail $cfg.to $cfg.cc $subject $html $zip
        if ($LogsNow) { Write-Host ('Test logs email sent to ' + $cfg.to + ' (' + $logs.Count + ' PC logs). Check the Sent Items folder in Outlook.') }
        else { [IO.File]::WriteAllText((Join-Path $d.FullName 'sent.txt'), 'sent ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' to ' + $cfg.to + ' from ' + $env:COMPUTERNAME + ' (' + $logs.Count + ' logs)', $UTF8) }
        Log ('logs ' + $d.Name + ': sent to ' + $cfg.to + ' (' + $logs.Count + ' PCs, ' + $totalProblems + ' problems)')
        LogsSay ('night ' + $d.Name + ': SENT to ' + $cfg.to)
        WriteStatus @{ lastLogsSentAt = (NowMs); lastLogsNight = $d.Name }
        if ($zip) { try { Remove-Item -LiteralPath $zip -Force } catch {} }
      } finally {
        try { Remove-Item -LiteralPath $lock -Force } catch {}
      }
    } catch {
      Log ('logs ' + $d.Name + ': FAILED ' + $_.Exception.Message)
      LogsSay ('night ' + $d.Name + ': FAILED ' + $_.Exception.Message)
      if ($LogsNow) { Write-Host ('Logs email NOT sent: ' + $_.Exception.Message) }
      WriteStatus @{ lastLogsError = ('logs email: ' + $_.Exception.Message); lastLogsErrorAt = (NowMs) }
    }
  }
  # night folders kept 30 days
  Get-ChildItem -LiteralPath $logsDir -Directory | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } |
    ForEach-Object { try { Remove-Item -LiteralPath $_.FullName -Recurse -Force } catch {} }
}

# one run at a time (a slow Outlook must not start a second copy)
$mtx = New-Object System.Threading.Mutex($false, $(if ($LogsOnly) { 'Local\BriefingViewLogsEmail' } else { 'Local\BriefingViewEmail' }))
$have = $false
try { $have = $mtx.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $have = $true }
if (-not $have) { exit 0 }
try {
  if (-not (Test-Path -LiteralPath $MailFolder)) { New-Item -ItemType Directory -Path $MailFolder -Force | Out-Null }
  if ($TestTo) {
    $to = CleanList $TestTo
    SendMail $to '' 'Briefing View - test email' ('This is a test from Briefing View on ' + $env:COMPUTERNAME + '. If you can read it, the briefing pictures can be emailed from this PC.') @() ''
    Log ('test email sent to ' + $to)
    WriteStatus @{ lastTestAt = (NowMs); lastTestTo = $to }
    Write-Host ('Test email sent to ' + $to + '. Check the Sent Items folder in Outlook.')
    exit 0
  }
  if ($LogsOnly) {
    $statusFile = Join-Path $MailFolder 'logs_status.json'
    try { ProcessLogs } catch { LogsSay ('ERROR ' + $_.Exception.Message) }
    if (-not $script:logsState) { $script:logsState = 'nothing to send (every night already sent)' }
    WriteStatus @{ lastRunAt = (NowMs); lastRun = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'); state = $script:logsState; script = $PSCommandPath; mailFolder = $MailFolder }
    exit 0
  }                                 # the manager's PC: the nightly logs only
  WriteStatus @{}                                                        # heartbeat: the Health page shows "Ready"
  if (Test-Path -LiteralPath $outbox) {
    Get-ChildItem -LiteralPath $outbox -Directory | Sort-Object Name | ForEach-Object {
      try { ProcessSlot $_ } catch { Log ($_.ToString()) }
    }
  }
  # housekeeping: sent pictures kept 14 days, failed 30 days, the log under 1 MB
  foreach ($pair in @(@($sentDir, 14), @($failDir, 30))) {
    if (Test-Path -LiteralPath $pair[0]) {
      Get-ChildItem -LiteralPath $pair[0] -Directory | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$pair[1]) } |
        ForEach-Object { try { Remove-Item -LiteralPath $_.FullName -Recurse -Force } catch {} }
    }
  }
  if ((Test-Path -LiteralPath $logFile) -and (Get-Item -LiteralPath $logFile).Length -gt 1MB) {
    $keep = Get-Content -LiteralPath $logFile -Tail 2000 -Encoding UTF8
    [IO.File]::WriteAllLines($logFile, $keep, $UTF8)
  }
} catch {
  $err = $_.Exception.Message
  Log ('ERROR ' + $err)
  WriteStatus @{ lastError = $err; lastErrorAt = (NowMs) }
  if ($TestTo) { Write-Host ('Test email NOT sent: ' + $err) }
} finally {
  if ($have) { try { $mtx.ReleaseMutex() } catch {} }
}
