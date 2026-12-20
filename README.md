# Media Remote

A premium dark **Android remote control for Emby** that runs as a lightweight WebView app. It talks over your local Wi-Fi/LAN to a small **Windows key-injection receiver** on your PC. The receiver injects real Windows keyboard shortcuts into the Emby browser window, so the Android app works alongside Emby's own web UI rather than replacing it.

- **Android app:** the entire remote UI (HTML/CSS/JS) is self-contained inside the Android project; there is no remote website, cloud service, account, or desktop UI.
- **Windows receiver:** a console-only Node.js agent. It has no window or UI of its own; its only job is to focus the Emby browser window and send whitelisted keyboard shortcuts through `SendInput`.
- **Debug APK:** [`MediaRemote-debug.apk`](MediaRemote-debug.apk) in the project root.

---

## 1. Quick start

### On the Windows PC (Emby PC)

1. Install **Node.js 18 or newer** from <https://nodejs.org/> (LTS is fine).
2. Keep this project folder on the PC (for example `C:\MediaRemote`).
3. Double-click **`start.bat`**.

`start.bat` checks Node.js, installs the three receiver dependencies on the first run (`express`, `ws`, `koffi`), and starts the receiver. Keep the black console window open while using the remote. The console prints the addresses to enter in the app:

```text
PC address: 192.168.0.101    Port: 8765    PIN: 1234
```

4. Open **Emby** in a browser window on the PC (Chrome, Edge, Firefox, Brave, Opera, Vivaldi, or Chromium) and go to your Emby server, for example `http://192.168.0.101:8096/web/index.html`. Leave it on the movie/TV show/music page you want to control.
5. If Windows Firewall asks, allow **Node.js** on **Private networks**. (Or run `start.bat` once as administrator and allow the prompt.)

Manual start from a terminal also works:

```bat
npm install
npm start
```

### On the Android phone

1. Copy **`MediaRemote-debug.apk`** to the phone and open it, allowing "Install unknown apps" for your file manager if prompted.
   - Or with USB debugging: `adb install -r MediaRemote-debug.apk`
2. Open **Media Remote**.
3. Enter:
   - **PC address:** the LAN address shown by the receiver console, e.g. `192.168.0.101` (or paste the full receiver URL `http://192.168.0.101:8765`).
   - **Port:** `8765` (unless you changed it in `receiver/config.json`).
   - **Pairing PIN:** `1234` (unless you changed it in `receiver/config.json`).
4. Tap **Test connection** (optional; checks the receiver is reachable) and **Save & connect**.
5. The status pill turns green **Connected**, the target strip shows the detected Emby window, and the controls send shortcuts to the PC.

The phone and PC must be on the same LAN/Wi-Fi. A phone hotspot with the PC connected also works. The app remembers the saved host, port, and PIN in private WebView storage and reconnects automatically after Wi-Fi blips or when brought back to the foreground.

> The default PIN `1234` is a convenience for first pairing. Change it before using the remote on a shared network (see [Configuration](#4-configuration)).

---

## 2. Controls and keyboard shortcuts

Tap a control to send one shortcut. **Rewind**, **Fast-forward**, **Vol −**, and **Vol +** repeat while held (first command immediately, then every 150 ms after a 420 ms hold).

| Android control | Windows shortcut | What it does in the Emby web UI |
|---|---|---|
| Back | `Alt + Left` | Browser/app back |
| Home | `Home` | Home (page context) |
| Forward | `Alt + Right` | Browser/app forward |
| Previous | `Ctrl + B` | Previous track / item |
| Play / Pause (large button) | `Space` | Toggle playback |
| Next | `Ctrl + F` | Next track / item |
| Rewind (hold to repeat) | `Shift + Left` | Rewind / seek backward |
| Stop | `Ctrl + Shift + S` | Stop playback |
| Fast-forward (hold to repeat) | `Shift + Right` | Fast-forward / seek forward |
| Vol − (hold to repeat) | `F9` | Windows system volume down |
| Mute | `F8` | Windows system mute |
| Vol + (hold to repeat) | `F10` | Windows system volume up |
| Audio | `Ctrl + Shift + A` | Audio track selector |
| Subtitles | `Ctrl + U` | Subtitle track selector |
| Fullscreen | `F` | Toggle fullscreen |
| Play selected | `Ctrl + Shift + P` | Play the focused/selected item |
| Scroll up | `PageUp` | Scroll the Emby list up |
| Scroll down | `PageDown` | Scroll the Emby list down |
| End | `End` | Jump to the end of the list |

The receiver is the single source of truth for shortcuts. Its command whitelist also includes extra IDs for future/alternate use (`nav.backAlt` = `Alt+B`, `play.toggleAlt` = `Ctrl+P`, `play.skipForward` = `Ctrl+Shift+F`, `play.skipBackward` = `Ctrl+Shift+B`, `play.rewindArrow` = `Left`, `play.fastForwardArrow` = `Right`, `chapter.next` = `PageUp`, `chapter.previous` = `PageDown`, `volume.muteAlt` = `M`). **Clients can only send command IDs from this whitelist**; they cannot send arbitrary key codes, text, or shell commands.

Notes:

- Windows volume keys (`F8`/`F9`/`F10`) change the **PC's system volume**, independent of which window has focus.
- Emby's browser shortcuts are those of the Emby web client. If a particular browser has a conflicting shortcut, the receiver's mapping can be changed centrally in `receiver/src/commands.js` (and tests updated).

---

## 3. Files and architecture

```text
MediaRemote-debug.apk                 Built, signed debug APK (install this on the phone)
start.bat                              Double-click launcher for the Windows receiver
receiver/
  config.json                          Receiver settings (bind, port, PIN, target title/process)
  server.js                            HTTP + WebSocket server, auth, status monitor
  src/commands.js                      Central command whitelist and shortcut table
  src/keycodes.js                      Windows virtual-key tokens + chord compiler
  src/config.js                        Config/env loading and validation
  src/network.js                       LAN-address guard, Origin allowlist, LAN URL discovery
  src/executor.js                      Serial command queue + error mapping
  src/platform/dry-run.js              Protocol-only receiver (no key injection; for testing)
  src/platform/windows.js              Koffi/FFI window targeting, focus verification, SendInput
  src/platform/index.js                Platform selection
  test/                                node:test unit + protocol tests
app/
  src/main/java/com/mediaremote/app/MainActivity.kt   Android WebView shell
  src/main/assets/www/                 index.html, styles.css, app.js (the entire remote UI)
  src/main/res/                        Theme, colors, launcher icons
  build.gradle.kts                     Android module config
package.json                           Receiver scripts/dependencies
```

**Data flow**

```text
Android WebView UI  ──HTTP GET /api/health──▶  receiver (connection test)
        │
        └──WebSocket ws://PC:8765/ws──▶  receiver
                 auth {pin}  ──▶  ready {target, commands}
                 command {id, command}  ──▶  windows.js
                                               ├─ find "Emby" browser window
                                               ├─ restore + focus it
                                               ├─ verify GetForegroundWindow() is the target
                                               └─ SendInput(shortcut key events)
                 result {id, ok, target}  ◀──
```

The UI is served by `MainActivity` from a virtual `http://appassets.local` origin (assets are intercepted in `shouldInterceptRequest`). This gives the page a normal web origin so it can open a LAN WebSocket and issue a CORS health request without `file://` or mixed-content restrictions. External navigation is blocked; only the bundled remote page loads.

---

## 4. Configuration

Edit **`receiver/config.json`** (restart the receiver after editing):

```json
{
  "bind": "0.0.0.0",
  "port": 8765,
  "pin": "1234",
  "targetWindowTitle": "Emby",
  "targetProcess": "(chrome|msedge|firefox|brave|opera|vivaldi|chromium)\\.exe"
}
```

| Setting | Default | Meaning |
|---|---|---|
| `bind` | `0.0.0.0` | Network interface to listen on. Keep `0.0.0.0` for phone access. `127.0.0.1` would restrict to the PC itself. |
| `port` | `8765` | TCP port for HTTP + WebSocket. Change the same port in the Android app if you change it here. |
| `pin` | `1234` | Pairing PIN required for status and commands. Change it and enter the new PIN in the Android app. |
| `targetWindowTitle` | `Emby` | Case-insensitive regular expression matched against visible top-level window titles. |
| `targetProcess` | browser list above | Case-insensitive regular expression matched against the executable file name. Set to `""` to match any process. |

Environment variables override the file: `MEDIA_REMOTE_BIND`, `MEDIA_REMOTE_PORT`, `MEDIA_REMOTE_PIN`, `MEDIA_REMOTE_TARGET_TITLE`, `MEDIA_REMOTE_TARGET_PROCESS`, `MEDIA_REMOTE_DRY_RUN=1`, and `MEDIA_REMOTE_CONFIG` (alternate config file path). `--dry-run` on the command line also enables dry-run mode.

**Dry-run mode** (for checking the phone-to-PC link without injecting keys):

```bat
npm run start:dry
```

In dry-run, the receiver speaks the full protocol and records commands, but never calls `SendInput`. The Android "Test connection" screen warns when the receiver is in dry-run mode.

**Using a browser other than the listed ones?** Update `targetProcess` to include it (for example add `arc` or `librewolf`), or set it to `""`. **Emby window title not matching?** The default expects "Emby" in the browser tab/window title; adjust `targetWindowTitle` if your Emby page title differs.

---

## 5. LAN addresses, firewall, and pairing

- The receiver prints every non-loopback IPv4 LAN address it finds at startup, with the network interface name. Use the one on the same network as the phone (Wi-Fi/Ethernet; ignore virtual adapters such as VPNs, WSL, or Hyper-V if they are not the phone's network).
- If the PC has multiple addresses, the Android app's **PC address** field accepts a hostname/IP or a pasted full URL (`http://192.168.0.110:8765`); the **Port** field is separate and defaults to `8765`.
- If the phone cannot reach the PC:
  1. Confirm both devices are on the same Wi-Fi/LAN and that the router has **AP/client isolation disabled** (guest Wi-Fi often blocks phone-to-PC traffic).
  2. On Windows, allow **Node.js** through **Windows Defender Firewall → Allow an app → Private networks** for TCP port `8765`, or create an inbound rule for Private profile TCP `8765`.
  3. Run `ipconfig` on the PC and use the IPv4 address of the active Wi-Fi/Ethernet adapter.
  4. Check the receiver console is still open and says `RUNNING` on `0.0.0.0:8765`.
- **Do not port-forward** the receiver to the internet and do not put it on a public network. It is designed for a trusted home LAN.
- The Android app keeps its saved connection info locally. To change the PC, open the settings gear (or tap the status pill) and edit the fields; **Disconnect** stops automatic reconnection until you reconnect or save again.

### Security model of the receiver

- Binds to the LAN by default, but rejects requests and upgrades from non-loopback/non-private (RFC 1918 / link-local / IPv6 ULA) addresses.
- Requires the pairing PIN on the WebSocket (`auth` message) and on `GET /api/status` and `POST /api/command` (`X-Pairing-Pin` header, or `Authorization: Bearer <pin>`), using constant-time comparison. `/api/health` is unauthenticated and returns only service status, version, platform, dry-run flag, and whether a target window is currently detected.
- Only accepts predefined command IDs from `receiver/src/commands.js`. Unknown IDs, wrong shapes, oversized JSON, binary frames, and unknown message types are rejected.
- Serializes commands in a bounded queue; returns `QUEUE_BUSY` or `RATE_LIMITED` rather than flooding Windows.
- Restricts browser origins to the Android app's virtual origin (`http://appassets.local` / `https://appassets.local`) and localhost; non-browser clients (tests, curl) send no `Origin` header.
- On Windows, only injects after finding a window matching both configured title and process patterns, restoring/focusing it, and **re-verifying `GetForegroundWindow()` is that window immediately before `SendInput`**. If targeting or focus cannot be verified, no keys are sent. Key-up events for every key in a chord are always sent, with forced releases on partial failure and on shutdown.
- A held command from the phone is bounded by the client's pending-command cap and timeouts; the receiver's whitelist contains no dangerous OS shortcuts (no `Alt+F4`, no `Win` key, no shell/exec).

The PIN and traffic are transmitted in cleartext over the local network (HTTP/WebSocket, no TLS). That is intentional for a zero-setup LAN appliance; use it only on a home/private network you trust. For a higher-security setup, change the PIN, keep the receiver bound to the LAN behind your router's firewall, and do not expose port `8765` to the internet.

---

## 6. API summary (receiver)

Base URL: `http://<PC-LAN-IP>:8765`

| Endpoint | Auth | Description |
|---|---|---|
| `GET /` | none | JSON service banner. |
| `GET /api/health` | none | `{ ok, service, version, platform, dryRun, targetDetected }`. Used by **Test connection**. |
| `GET /api/status` | PIN | `{ ok, service, version, target, commands }` where `target = { detected, title, process, minimized, focused }` and `commands[id] = { label, shortcut }`. |
| `POST /api/command` | PIN | Body `{ "command": "<whitelisted id>" }`. Returns `{ ok, command, label, shortcut, target }` on success; on failure `{ ok:false, code, message, target? }` with an appropriate HTTP status (`400` bad/unknown command, `409` focus failed, `429` busy/rate limited, `503` target not found, `500` injection failed). |

**WebSocket**: `ws://<PC-LAN-IP>:8765/ws`

1. Server sends `{ type: 'hello', service, version, pinRequired: true }`.
2. Client sends `{ type: 'auth', pin, client: 'android-webview', version: '1.0.0' }` within 6 seconds.
   - Success: `{ type: 'ready', service, version, target, commands }`.
   - Failure: `{ type: 'error', code: 'AUTH_FAILED', message }` then close code `1008`.
3. Client sends `{ type: 'command', id, command }` → `{ type: 'result', id, ok, command, label, shortcut, target }` or `{ type: 'result', id, ok:false, code, message, target? }`.
4. Client may send `{ type: 'status' }` → `{ type: 'status', target }`; server pushes status only when the target state changes (polled every 3 s while clients are connected); `{ type: 'ping' }` → `{ type: 'pong', time }`.
5. Errors use `{ type: 'error', code, message }`.

`id` is a client-generated string echoed in the result (max 64 characters stored); the Android app uses it to match responses and suppress stale toasts.

---

## 7. Testing and verification

### Automated checks (run on this project)

```bash
npm test
```

The test suite (`receiver/test/commands.test.js`, `receiver/test/server.test.js`) checks:

- every required shortcut is present in the central command map with the exact key tokens and display text;
- every command compiles to balanced down/up events with modifiers released last, plus fail-safe release/shutdown events;
- `INPUT` conversion sets keyboard type, extended-key, and key-up flags;
- config validation and LAN/Origin guards;
- HTTP health/status/command behavior, CORS/preflight, PIN auth, unknown/invalid commands, malformed JSON, and oversized bodies;
- WebSocket auth success/failure/close code, origin/path rejection, ready catalog, all commands executing in order, unknown command rejection, status/ping, and target-unavailable errors (no keys injected);
- repeated commands complete serially in the dry-run receiver.

The Koffi FFI `INPUT` layout and `SendInput` array ABI were also validated against a C shared library on the build host: `sizeof(INPUT) = 40`, union offset `8`, and parsed key events match the expected virtual keys/flags on 64-bit.

### What could not be run on this Linux build host

- **Actual Windows `SendInput` into an Emby browser window** and the Windows firewall prompt require Windows. The receiver's Windows path (`koffi` → `user32.dll` / `kernel32.dll`) was built and its FFI layout verified, but it must be exercised on your PC: run `start.bat`, focus Emby once, and tap **Play/Pause** to confirm.
- **A physical Android phone on the same Wi-Fi as the PC** was not available. The APK was built, signed with the debug key, and inspected (`aapt2` badging, `apksigner` verification, assets packaged), and the receiver protocol was tested end-to-end over localhost; install the APK and test on your LAN.

### Building from source

Requirements: JDK 17, Android SDK with platform 36 and build-tools 35.0.0 (the build host used `/root/android-sdk`), Gradle 8.14.3+ (the project has no wrapper; use an installed `gradle`). Node.js 18+ for the receiver.

```bash
gradle assembleDebug
# -> app/build/outputs/apk/debug/app-debug.apk

# optional: refresh the root deliverable
cp app/build/outputs/apk/debug/app-debug.apk MediaRemote-debug.apk
```

The debug APK is signed with the Android debug keystore (`CN=Android Debug`) and is intended for direct installation/testing, not for Play Store distribution. For a release build, configure your own signing key and consider removing `android:usesCleartextTraffic` in favor of a network security config scoped to the receiver.

---

## 8. Troubleshooting

| Symptom | Check |
|---|---|
| **Offline / "PC unreachable"** | Receiver window open? Phone and PC on the same LAN? Correct PC IP in app (not the Emby port `8096`; the receiver default is `8765`)? Windows Firewall allows Node.js on Private networks? |
| **"PIN rejected"** | PIN in the app matches `pin` in `receiver/config.json` (default `1234`). Open the settings gear, re-enter, Save & connect. |
| **Connected, but "Emby window not found"** | Open Emby in a supported browser and make sure its window title contains `Emby`. Check `targetWindowTitle` / `targetProcess` in `receiver/config.json`; set `targetProcess` to `""` to allow any browser while testing. |
| **"Could not focus Emby — click its window once on the PC"** | Windows may refuse foreground changes from a background process (especially if another app is elevated or a game is fullscreen). Click the Emby window once, then retry. Nothing is injected unless focus is verified. |
| **Keys don't reach Emby / go to the wrong window** | The receiver verifies the Emby window is foreground before every command. If another app stole focus, bring Emby forward on the PC. F8/F9/F10 are Windows system volume keys and intentionally work regardless of the focused window. |
| **Test connection says DRY-RUN** | You started the receiver with `--dry-run` / `npm run start:dry`. Start it normally via `start.bat` or `npm start` on Windows. |
| **Nothing happens on Windows** | Confirm the PC is actually Windows (the non-dry-run receiver only runs on Windows), Node.js is 64-bit (recommended), and the receiver console logs commands such as `[cmd] play.toggle (Space) -> chrome.exe`. If the console shows an error, that is the message to troubleshoot. |
| **App opens with settings sheet and no host** | First run. Enter the PC address/port/PIN printed by the receiver and tap **Save & connect**. |
| **Phone can reach internet but not the PC** | Many guest/office Wi-Fi networks block client-to-client traffic. Use a home Wi-Fi network or a phone hotspot with the PC joined to it. |

## 9. Scope / limitations

- Android-only remote UI; Windows only hosts the console receiver (no Windows UI, tray app, executable installer, or Electron app).
- No accounts, database, cloud relay, or internet mode; commands work only on the local network.
- Emby playback control relies on the Emby web client's keyboard shortcuts in the focused browser window. It does not call Emby's server API.
- Windows `F8`/`F9`/`F10` control system volume/mute, not Emby's in-page player volume slider.
- HTTP/WebSocket LAN traffic is not TLS-encrypted; use the PIN and keep the receiver on a trusted private network.
- Debug APK only; configure release signing for wider distribution.
