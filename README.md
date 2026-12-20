# Media Remote

A premium dark **Android remote control** that runs as a lightweight WebView app. It talks over your local Wi-Fi/LAN to a small **Windows key-injection receiver** on your PC. The receiver sends real Windows keyboard shortcuts through `SendInput` to **whichever application, browser, website, or media player currently has focus** — it does not search for, match, or force-focus Emby or any other window. Emby Web is the primary use case, but the remote works globally.

- **Android app:** the entire remote UI (HTML/CSS/JS) is self-contained inside the Android project; there is no remote website, cloud service, account, or desktop UI.
- **Windows receiver:** a standalone console executable ([`releases/MediaRemote-Windows.exe`](releases/MediaRemote-Windows.exe), no Node.js install needed). It has no window or UI of its own; its only job is to send whitelisted keyboard shortcuts through `SendInput` to the active foreground window.
- **Debug APK:** [`releases/MediaRemote-Android.apk`](releases/MediaRemote-Android.apk) (same build as [`MediaRemote-debug.apk`](MediaRemote-debug.apk) in the project root).

---

## 1. Quick start

### On the Windows PC

1. Copy the **`releases`** folder (or at least `MediaRemote-Windows.exe` and `config.json`) to the PC, for example `C:\MediaRemote`.
2. Double-click **`MediaRemote-Windows.exe`**. No Node.js, installer, or terminal setup is required; the Windows runtime and all dependencies are bundled inside the EXE.

Keep the black console window open while using the remote. The console prints the addresses to enter in the app:

```text
PC address: 192.168.0.101    Port: 8765    PIN: 1234
```

3. On the PC, click the application you want to control so it is the **foreground/active window** (for example a browser with Emby open at `http://192.168.0.101:8096/web/index.html`). Shortcuts are sent to whatever window is active when you press a remote button; the receiver never searches for or activates Emby or any browser for you.
4. If Windows Firewall asks, allow **MediaRemote-Windows.exe** on **Private networks**. (If you use the source `start.bat` instead, allow **Node.js**.)

Running from source with Node.js 18+ is still supported: install dependencies once with `npm install`, then double-click `start.bat` (or run `npm start`).

### On the Android phone

1. Copy **`releases/MediaRemote-Android.apk`** to the phone and open it, allowing "Install unknown apps" for your file manager if prompted.
   - Or with USB debugging: `adb install -r releases/MediaRemote-Android.apk`
2. Open **Media Remote**.
3. Enter:
   - **PC address:** the LAN address shown by the receiver console, e.g. `192.168.0.101` (or paste the full receiver URL `http://192.168.0.101:8765`).
   - **Port:** `8765` (unless you changed it in `config.json`).
   - **Pairing PIN:** `1234` (unless you changed it in `config.json`).
4. Tap **Test connection** (optional; checks the receiver is reachable) and **Save & connect**.
5. The status pill turns green **Connected**, the target strip reports the active foreground window (the Android UI's existing labels still say "Emby"), and the controls send shortcuts to the PC.

The phone and PC must be on the same LAN/Wi-Fi. A phone hotspot with the PC connected also works. The app remembers the saved host, port, and PIN in private WebView storage and reconnects automatically after Wi-Fi blips or when brought back to the foreground.

> The default PIN `1234` is a convenience for first pairing. Change it before using the remote on a shared network (see [Configuration](#4-configuration)).

---

## 2. Controls and keyboard shortcuts

Tap a control to send one shortcut. **Rewind**, **Fast-forward**, **Vol −**, and **Vol +** repeat while held (first command immediately, then every 150 ms after a 420 ms hold).

| Android control | Windows shortcut | Typical effect in the focused app / Emby Web |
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
- All other shortcuts go to the **currently active foreground window**, whatever application it is. Focus the app you want to control on the PC before pressing a remote button.
- Emby's browser shortcuts are those of the Emby web client. If a particular browser or app has a conflicting shortcut, the receiver's mapping can be changed centrally in `receiver/src/commands.js` (and tests updated).

---

## 3. Files and architecture

```text
releases/
  MediaRemote-Windows.exe              Standalone Windows receiver EXE (bundled Node runtime + Koffi)
  MediaRemote-Android.apk              Built, signed debug APK (install this on the phone)
  config.json                          Optional receiver settings next to the EXE (bind, port, PIN)
MediaRemote-debug.apk                  Same debug APK in the project root
start.bat                              Source launcher (requires Node.js) for double-clicking receiver/server.js
receiver/
  config.json                          Receiver settings for source runs (bind, port, PIN)
  server.js                            HTTP + WebSocket server, auth, status monitor
  src/commands.js                      Central command whitelist and shortcut table
  src/keycodes.js                      Windows virtual-key tokens + chord compiler
  src/config.js                        Config/env loading and validation
  src/network.js                       LAN-address guard, Origin allowlist, LAN URL discovery
  src/executor.js                      Serial command queue + error mapping
  src/platform/dry-run.js              Protocol-only receiver (no key injection; for testing)
  src/platform/windows.js              Koffi/FFI SendInput into the active foreground window (no targeting)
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
                                               └─ SendInput(shortcut key events) → active foreground window
                 result {id, ok, target}  ◀──
```

The UI is served by `MainActivity` from a virtual `http://appassets.local` origin (assets are intercepted in `shouldInterceptRequest`). This gives the page a normal web origin so it can open a LAN WebSocket and issue a CORS health request without `file://` or mixed-content restrictions. External navigation is blocked; only the bundled remote page loads.

---

## 4. Configuration

Edit the config file **next to the EXE** (`releases/config.json` when using `MediaRemote-Windows.exe`), or **`receiver/config.json`** when running from source, then restart the receiver:

```json
{
  "bind": "0.0.0.0",
  "port": 8765,
  "pin": "1234"
}
```

| Setting | Default | Meaning |
|---|---|---|
| `bind` | `0.0.0.0` | Network interface to listen on. Keep `0.0.0.0` for phone access. `127.0.0.1` would restrict to the PC itself. |
| `port` | `8765` | TCP port for HTTP + WebSocket. Change the same port in the Android app if you change it here. |
| `pin` | `1234` | Pairing PIN required for status and commands. Change it and enter the new PIN in the Android app. |

There is no target-window setting: commands always go to the active foreground window. Legacy `targetWindowTitle` / `targetProcess` keys left in an old config file are ignored safely.

Environment variables override the file: `MEDIA_REMOTE_BIND`, `MEDIA_REMOTE_PORT`, `MEDIA_REMOTE_PIN`, `MEDIA_REMOTE_DRY_RUN=1`, and `MEDIA_REMOTE_CONFIG` (alternate config file path). `--dry-run` on the command line also enables dry-run mode for source runs.

**Dry-run mode** (for checking the phone-to-PC link without injecting keys):

```bat
npm run start:dry
```

In dry-run, the receiver speaks the full protocol and records commands, but never calls `SendInput`. The Android "Test connection" screen warns when the receiver is in dry-run mode.

---

## 5. LAN addresses, firewall, and pairing

- The receiver prints every non-loopback IPv4 LAN address it finds at startup, with the network interface name. Use the one on the same network as the phone (Wi-Fi/Ethernet; ignore virtual adapters such as VPNs, WSL, or Hyper-V if they are not the phone's network).
- If the PC has multiple addresses, the Android app's **PC address** field accepts a hostname/IP or a pasted full URL (`http://192.168.0.110:8765`); the **Port** field is separate and defaults to `8765`.
- If the phone cannot reach the PC:
  1. Confirm both devices are on the same Wi-Fi/LAN and that the router has **AP/client isolation disabled** (guest Wi-Fi often blocks phone-to-PC traffic).
  2. On Windows, allow **MediaRemote-Windows.exe** (or **Node.js** when using `start.bat`) through **Windows Defender Firewall → Allow an app → Private networks** for TCP port `8765`, or create an inbound rule for Private profile TCP `8765`.
  3. Run `ipconfig` on the PC and use the IPv4 address of the active Wi-Fi/Ethernet adapter.
  4. Check the receiver console is still open and says `RUNNING` on `0.0.0.0:8765`.
- **Do not port-forward** the receiver to the internet and do not put it on a public network. It is designed for a trusted home LAN.
- The Android app keeps its saved connection info locally. To change the PC, open the settings gear (or tap the status pill) and edit the fields; **Disconnect** stops automatic reconnection until you reconnect or save again.

### Security model of the receiver

- Binds to the LAN by default, but rejects requests and upgrades from non-loopback/non-private (RFC 1918 / link-local / IPv6 ULA) addresses.
- Requires the pairing PIN on the WebSocket (`auth` message) and on `GET /api/status` and `POST /api/command` (`X-Pairing-Pin` header, or `Authorization: Bearer <pin>`), using constant-time comparison. `/api/health` is unauthenticated and returns only service status, version, platform, dry-run flag, and whether a foreground window is currently reported.
- Only accepts predefined command IDs from `receiver/src/commands.js`. Unknown IDs, wrong shapes, oversized JSON, binary frames, and unknown message types are rejected.
- Serializes commands in a bounded queue; returns `QUEUE_BUSY` or `RATE_LIMITED` rather than flooding Windows.
- Restricts browser origins to the Android app's virtual origin (`http://appassets.local` / `https://appassets.local`) and localhost; non-browser clients (tests, curl) send no `Origin` header.
- On Windows, injects whitelisted shortcuts through `SendInput` into the **currently active foreground window** — whichever application, browser, website, or media player has focus. The receiver never searches for Emby, matches browser titles/processes, or force-focuses any window. `GetForegroundWindow()` is read only to report status. Key-up events for every key in a chord are always sent, with forced releases on partial failure and on shutdown.
- A held command from the phone is bounded by the client's pending-command cap and timeouts; the receiver's whitelist contains no dangerous OS shortcuts (no `Alt+F4`, no `Win` key, no shell/exec).

The PIN and traffic are transmitted in cleartext over the local network (HTTP/WebSocket, no TLS). That is intentional for a zero-setup LAN appliance; use it only on a home/private network you trust. For a higher-security setup, change the PIN, keep the receiver bound to the LAN behind your router's firewall, and do not expose port `8765` to the internet.

---

## 6. API summary (receiver)

Base URL: `http://<PC-LAN-IP>:8765`

| Endpoint | Auth | Description |
|---|---|---|
| `GET /` | none | JSON service banner. |
| `GET /api/health` | none | `{ ok, service, version, platform, dryRun, targetDetected }`. Used by **Test connection**. `targetDetected` is informational foreground-window status. |
| `GET /api/status` | PIN | `{ ok, service, version, target, commands }` where `target = { detected, title, process, minimized, focused }` describes the current foreground window (informational only) and `commands[id] = { label, shortcut }`. |
| `POST /api/command` | PIN | Body `{ "command": "<whitelisted id>" }`. Returns `{ ok, command, label, shortcut, target }` on success; on failure `{ ok:false, code, message, target? }` with an appropriate HTTP status (`400` bad/unknown command, `429` busy/rate limited, `500` injection failed). Commands are never blocked by target-window detection. |

**WebSocket**: `ws://<PC-LAN-IP>:8765/ws`

1. Server sends `{ type: 'hello', service, version, pinRequired: true }`.
2. Client sends `{ type: 'auth', pin, client: 'android-webview', version: '1.0.0' }` within 6 seconds.
   - Success: `{ type: 'ready', service, version, target, commands }`.
   - Failure: `{ type: 'error', code: 'AUTH_FAILED', message }` then close code `1008`.
3. Client sends `{ type: 'command', id, command }` → `{ type: 'result', id, ok, command, label, shortcut, target }` or `{ type: 'result', id, ok:false, code, message, target? }`.
4. Client may send `{ type: 'status' }` → `{ type: 'status', target }`; server pushes status only when the foreground-window state changes (polled every 3 s while clients are connected); `{ type: 'ping' }` → `{ type: 'pong', time }`.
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
- WebSocket auth success/failure/close code, origin/path rejection, ready catalog, all commands executing in order, unknown command rejection, status/ping, and commands still executing when foreground-window status is unavailable (no target-detection gate);
- repeated commands complete serially in the dry-run receiver.

The Koffi FFI `INPUT` layout and `SendInput` array ABI were also validated against a C shared library on the build host: `sizeof(INPUT) = 40`, union offset `8`, and parsed key events match the expected virtual keys/flags on 64-bit.

### What could not be run on this Linux build host

- **Actual Windows `SendInput` into the focused application** and the Windows firewall prompt require Windows. `MediaRemote-Windows.exe` was cross-built on Linux as a Node.js SEA executable with the Koffi Windows addon embedded; the PE resource, checksum, Windows Koffi binary, and an equivalent Linux SEA (same bundle, Linux addon) were verified, but the Windows path must be exercised on your PC: run `MediaRemote-Windows.exe`, focus the app you want to control, and tap **Play/Pause** to confirm. (The EXE is unsigned, so Windows SmartScreen may ask you to confirm **More info → Run anyway**.)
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
| **Keys go to the wrong application** | The receiver injects into whatever window is active on the PC when the command arrives. Click the intended application/browser on the PC first, then press the remote button. The receiver does not detect, search for, or focus Emby or any other window. |
| **Connected, but no target shown in the app** | The status strip is informational and reports the foreground window; if Windows did not report one, commands are still sent to the active window. The app's existing labels still say "Emby". |
| **Test connection says DRY-RUN** | You started the receiver with `--dry-run` / `npm run start:dry`. Start it normally via `start.bat` or `npm start` on Windows. |
| **Nothing happens on Windows** | Confirm the PC is actually Windows (the non-dry-run receiver only runs on Windows) and that the intended app is focused. The receiver console logs commands such as `[cmd] play.toggle (Space) -> active window (chrome.exe)`. If the console shows an error, that is the message to troubleshoot. |
| **App opens with settings sheet and no host** | First run. Enter the PC address/port/PIN printed by the receiver and tap **Save & connect**. |
| **Phone can reach internet but not the PC** | Many guest/office Wi-Fi networks block client-to-client traffic. Use a home Wi-Fi network or a phone hotspot with the PC joined to it. |

## 9. Scope / limitations

- Android-only remote UI; Windows hosts the console receiver as a standalone unsigned EXE (`releases/MediaRemote-Windows.exe`) with no installer, tray app, or Electron UI.
- No accounts, database, cloud relay, or internet mode; commands work only on the local network.
- Keyboard shortcuts are delivered to the focused application's own shortcut handling (for example the Emby web client in a browser). The receiver does not call Emby's server API or target a particular window.
- Windows `F8`/`F9`/`F10` control system volume/mute, not Emby's in-page player volume slider.
- HTTP/WebSocket LAN traffic is not TLS-encrypted; use the PIN and keep the receiver on a trusted private network.
- Debug APK only; configure release signing for wider distribution.
