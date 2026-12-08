# Energy Saver

Three jobs in one small Node app, with a LAN web page you can use from the iPad:

1. **Stale cache and log cleaner.** Deletes old temp files, old npm logs, and rotated logs. Runs on a daily schedule, or on demand from the page or the command line. It shows a preview before anything is deleted.
2. **Idle-sleep manager.** When the PC has had no keyboard or mouse input and no web activity for a set time, and no keep-awake programs (like `ffmpeg`) are running, it puts the PC to sleep. A separate wake relay on an always-on device brings it back with a button.
3. **CPU optimizer.** When the whole CPU stays heavily loaded, it lowers the priority of busy programs you list (like Teams or OneDrive), so they stop competing with other work. Lower CPU use means less power and less heat. It never stops or kills anything, and it restores priorities when the load drops. Automatic mode is off by default.

The environmental benefit: a desktop left idle all night draws power for nothing, stale caches and logs waste disk space and write cycles, and sustained CPU load draws power and heats the machine.

## CPU optimizer

- Check first: `node cpu-cli.js` shows the load, the busiest processes, and what would be lowered. Nothing changes.
- Lower now: `node cpu-cli.js --apply` (or **Lower busy programs now** on the page).
- Restore: `node cpu-cli.js --restore` (or **Restore all priorities**). Every change is recorded in `data/cpu-state.json`.
- Automatic: set `cpuOptimizer.enabled` to `true` in `config.json`. The server checks every two minutes and acts only after two high-load checks in a row.

Settings (in `cpuOptimizer`): `loadPct` (lower when total load is at or above this, default 80), `restoreBelowLoad` (restore below this, default 40), `procMinPct` (only programs using at least this share of the CPU, default 10), and `lowerNames` (program names to consider, without `.exe`). Only programs in `lowerNames` are ever touched, and only ones at Normal or higher priority.

Limits: Windows may refuse to change priority for some system or elevated programs; those are skipped and reported as not lowered. Temperature is not read directly; lower load is the lever used.

## Setup (Windows)

Requires Node.js 18 or newer. No npm install is needed; there are no dependencies.

1. Copy the example config and edit the paths to match your machine:
   ```powershell
   cd C:\Users\nachi\energy-saver
   copy config.example.json config.json
   ```
2. Start the web app with a password of at least 8 characters:
   ```powershell
   $env:GREEN_TOKEN = "choose-a-long-password"
   node server.js
   ```
3. On the iPad (same Wi-Fi), open `http://<PC IP>:8090` and sign in.

Preview the cleaner from the command line (nothing is deleted):
```powershell
node cli.js
```
Delete for real:
```powershell
node cli.js --apply
```

## Wake the PC from the iPad (wake relay)

When the PC sleeps, its web server stops too, so the **wake relay has to run on something that stays on**: a router that supports Wake-on-LAN tools, a Raspberry Pi, or another PC on the same network.

On the PC, once:
- In BIOS/UEFI, enable Wake on LAN or "Power on by PCI-E/LAN".
- In Device Manager, open the network adapter's **Properties → Power Management** and tick **Allow this device to wake the computer** and **Only allow a magic packet to wake the computer**.
- Note the adapter's MAC address (`ipconfig /all`, the Physical Address line).

On the always-on device:
```powershell
$env:GREEN_TOKEN = "choose-a-long-password"
$env:WOL_MAC = "AA-BB-CC-DD-EE-FF"   # the PC's wired adapter MAC
node wake-relay.js
```
Then open `http://<relay IP>:8091` on the iPad, enter the password, and tap **Wake the PC**.

Wake-on-LAN works over wired Ethernet most reliably. Wi-Fi wake depends on the adapter and driver.

## Settings (`config.json`)

| Setting | Meaning |
| --- | --- |
| `targets[].path` | Folder to clean. `%VAR%` is expanded from environment variables. |
| `targets[].olderThanDays` | Only files last changed more than this many days ago are matched. |
| `targets[].recursive` | Include subfolders. |
| `targets[].match` | Regular expression on the file name. Narrow it to be safe. |
| `idleSleep.enabled` | Turn idle sleep on or off. |
| `idleSleep.minutes` | Idle time before sleep. |
| `idleSleep.keepAwakeProcesses` | Process names that block sleep while running. |
| `schedule.time` | Daily cleanup time (24-hour clock). The scheduled run is applied, not a preview. |

Environment variables: `PORT` (default 8090), `HOST` (default `0.0.0.0`; use `127.0.0.1` to allow only this PC), `GREEN_CONFIG` (use a different config file).

## Safety

- The cleaner is a dry run unless you explicitly apply it. The web page asks for confirmation before deleting.
- It never follows symbolic links, refuses broad paths such as `C:\`, and skips files that another program has locked.
- Every applied run is logged to `data/cleanup-log.jsonl`.
- Sign-in uses a random session cookie (HttpOnly, SameSite=Strict). Five wrong passwords lock that address out for five minutes. The wake relay has the same lockout.
- Requests from other websites are refused.
- Sleep only happens after both the PC and the web app have been idle for `minutes`, and never while a cleanup is running or a keep-awake program is running.
- After the PC wakes (for example from the wake relay), the idle timer starts again, so it stays awake for at least `minutes`.
- Set `GREEN_SLEEP_DISABLED=1` to test the sleep logic without sleeping the PC. The server then logs what it would have done.

## Limits

- The idle-sleep manager only runs while the PC is awake, so it cannot wake the PC itself. That is what the relay is for.
- The cleaner covers one machine per config. To cover other dev machines or servers, copy the project there with its own `config.json`, and run it with Windows Task Scheduler or cron.
- "Sleep" means Windows sleep (S3). If the PC does not sleep, run `powercfg /requests` in an admin PowerShell to see what is blocking it, and check that sleep is not disabled under **Settings → Power**.
