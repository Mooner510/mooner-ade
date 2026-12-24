// Windows: how a program that is about to end starts the app (the update helper in update-windows.js, the watcher in recovery-watch.js).
//
// A process keeps the number of the one that started it, also after that one has ended, and Windows soon gives the number to an unrelated program.
// Whatever ends "everything below" a process by following these numbers can then take the app for a child of that stranger. Git Bash's `timeout` and
// `kill` do (they never compare start times), and a test run ended with `timeout` closed a running app that way. So the app must not be left with a
// parent that is gone: the Explorer that shows the user's desktop starts it. It runs from sign-in to sign-out, and it is also what a start from the
// Start menu or a shortcut comes from. `explorer.exe <path>` is not the same: that starts the app from a temporary Explorer, gone minutes later.

// Defines Start-App for a PowerShell script. The desktop is asked in the background, because a call into an Explorer that hangs never returns.
// When no app shows up (no desktop, another shell, a hang), the script starts it itself, which is how it was always started: a start that depends on
// Explorer alone could leave the user without the app after an update. ELECTRON_NO_ATTACH_CONSOLE matters only there (update-windows.js says why).
// An app that runs as administrator is never handed over: the desktop would start it without those rights, and it could not reach its terminals.
export const START_APP = [
  'function Start-App($Exe) {',
  '  $since = Get-Date',
  '  $ask = [PowerShell]::Create().AddScript({',
  '    param($Exe)',
  '    $handle = 0',
  // 8: SWC_DESKTOP, 1: SWFO_NEEDDISPATCH. The Application of that window lives in the desktop's Explorer; the first one only finds it.
  "    (New-Object -ComObject Shell.Application).Windows().FindWindowSW(0, 0, 8, [ref]$handle, 1).Document.Application.ShellExecute($Exe, '', '', 'open', 1)",
  '  }).AddArgument($Exe)',
  '  $asked = $null',
  '  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
  '  if (-not $admin) { try { $asked = $ask.BeginInvoke() } catch { } }',
  '  $name = [IO.Path]::GetFileNameWithoutExtension($Exe)',
  '  for ($i = 0; $asked -and $i -lt 60; $i++) {',
  '    if (Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Exe -and $_.StartTime -ge $since }) { return }',
  "    if ($asked.IsCompleted -and ($ask.HadErrors -or $ask.InvocationStateInfo.State -eq 'Failed')) { break }",
  '    Start-Sleep -Milliseconds 250',
  '  }',
  "  $env:ELECTRON_NO_ATTACH_CONSOLE = '1'",
  '  Start-Process -FilePath $Exe',
  '}'
];

// The same as a script of its own: `powershell.exe -File <this> <exe>`. Exit code 1: the app could not be started.
export const START_SCRIPT = ['param($Exe)', ...START_APP, 'try { Start-App $Exe } catch { exit 1 }', ''].join('\n');
