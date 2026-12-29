// Settings > Wake the PC for the bot (Windows): how to let the PC sleep between the 4H closes, with the commands to
// copy. Two tasks of Windows' own Task Scheduler do it; the app itself never touches them.

import { $, copyText } from './util.js';

const RUN = '-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries';
const times = (day, weekend) => `$t = @(\n${day.map((x) => `  New-ScheduledTaskTrigger -Daily -At '${x}'\n`).join('')}  New-ScheduledTaskTrigger -Weekly -DaysOfWeek Saturday,Sunday -At '${weekend}'\n)`;
export const COMMANDS = {
  setup: `# Wake up 15 minutes before
${times(['23:45', '03:45'], '07:45')}
$a = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c exit'
$s = New-ScheduledTaskSettingsSet -WakeToRun ${RUN}
Register-ScheduledTask -TaskName 'Wickline wake' -Trigger $t -Action $a -Settings $s -Force

# Sleep 25 minutes after, only if nobody has used the PC for 10 minutes
${times(['00:25', '04:25'], '08:25')}
$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-WindowStyle Hidden -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState(0, $false, $false)"'
$s = New-ScheduledTaskSettingsSet -RunOnlyIfIdle -IdleDuration 00:10:00 -IdleWaitTimeout 00:30:00 ${RUN}
Register-ScheduledTask -TaskName 'Wickline sleep' -Trigger $t -Action $a -Settings $s -Force
`,
  undo: "Unregister-ScheduledTask -TaskName 'Wickline wake','Wickline sleep' -Confirm:$false\n",
  pause: "Disable-ScheduledTask -TaskName 'Wickline sleep'\n",
  resume: "Enable-ScheduledTask -TaskName 'Wickline sleep'\n",
  check: "Get-ScheduledTask -TaskName 'Wickline*'\n",
};
const LABELS = { setup: 'Set it up', undo: 'Undo it', pause: 'Stop it from sleeping (a movie, a download)', resume: 'Let it sleep again', check: 'Check whether it is there' };

/** Adds the section to the settings. */
export function setupWakeHelp() {
  if (!/Windows/.test(navigator.userAgent)) return;
  const box = document.createElement('div');
  box.id = 'set-wake';
  box.className = 'set-history';
  box.innerHTML = `<div class="set-sec">Wake the PC for the bot</div>
    <p class="form-note">Lets this PC sleep at night and wake for the bot's 4H candles. Times are Philippine time, on a PC set to that time.</p>
    <details class="set-adv"><summary>Show the steps and commands</summary>
      <table class="form-note" style="width:100%;text-align:left;margin-bottom:8px"><tr><th>Candle close</th><th>Wakes</th><th>Sleeps</th></tr><tr><td>12am, every day</td><td>11:45pm</td><td>12:25am</td></tr><tr><td>4am, every day</td><td>3:45am</td><td>4:25am</td></tr><tr><td>8am, Sat and Sun</td><td>7:45am</td><td>8:25am</td></tr></table>
      <ol class="form-note" style="padding-left:18px;margin:0 0 8px;display:grid;gap:4px"><li>Control Panel > Power Options > Change plan settings > Change advanced power settings > Sleep > <b>Allow wake timers</b>: Enable.</li><li>Right-click the Start button and open <b>Terminal (Admin)</b> or <b>PowerShell (Admin)</b>.</li><li>Copy a command below, paste it there and press Enter.</li><li>Leave Wickline open with the bot running, and use <b>Sleep</b>, not Shut down. Stay signed in; a locked screen is fine.</li></ol>
      ${Object.entries(LABELS).map(([k, label]) => `<div style="margin-bottom:10px"><div style="display:flex;align-items:center;gap:8px;margin-bottom:4px"><b style="flex:1;font-size:12.5px">${label}</b><button type="button" class="btn-ghost" data-copy="${k}" aria-label="Copy: ${label}">Copy</button></div><pre class="field" tabindex="0" style="height:auto;max-height:110px;margin:0;padding:8px;overflow:auto;white-space:pre;font:11.5px/1.5 var(--mono);user-select:text"></pre></div>`).join('')}
      <p class="form-note">If you're using the PC, nothing happens: it only sleeps after 10 minutes without mouse or keyboard. A video may count as not using it. Undoing leaves "Allow wake timers" as it is. To see that it worked, look in the bot's live log for an "All read" line just after 12am and 4am.</p>
    </details>`;
  box.querySelectorAll('pre').forEach((el, i) => { el.textContent = COMMANDS[Object.keys(LABELS)[i]].trim(); });
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    b.textContent = await copyText(COMMANDS[b.dataset.copy], b) ? 'Copied' : 'Select it instead';
    setTimeout(() => { b.textContent = 'Copy'; }, 2000);
  });
  ($('#set-keys') || $('#set-sync') || $('#set-binance') || $('#set-history')).after(box);
}

/** Opens the settings at this section. */
export function showWakeHelp() {
  $('#settings-btn').click();
  setTimeout(() => { const box = $('#set-wake'); if (!box) return; box.querySelector('details').open = true; box.scrollIntoView({ block: 'start' }); }, 60);
}
