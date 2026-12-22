# Media Remote

A premium dark **Android remote control** that runs as a lightweight WebView app. It talks over your local Wi-Fi/LAN to a small **Windows key-injection receiver** on your PC. The receiver sends real Windows keyboard shortcuts through `SendInput` to **whichever application, browser, website, or media player currently has focus** — it does not search for, match, or force-focus Emby or any other window. Emby Web is the primary use case, but the remote works globally.

- **Android app:** the entire remote UI (HTML/CSS/JS) is self-contained inside the Android project; there is no remote website, cloud service, account, or desktop UI. The app **scans the LAN for the receiver automatically** — there is no setup form, no manual PC address/port entry, and no PIN prompt.
- **Windows receiver:** a standalone console executable ([`releases/MediaRemote-Windows.exe`](releases/MediaRemote-Windows.exe), no Node.js install needed). It has no window or UI of its own; it sends whitelisted keyboard shortcuts through `SendInput` to the active foreground window and answers UDP LAN discovery probes so the Android app can find it.
- **Signed release APK:** [`releases/MediaRemote-Android.apk`](releases/MediaRemote-Android.apk) (same build as [`MediaRemote-release.apk`](MediaRemote-release.apk) in the project root; signed with the project release key, version **1.2.0**).

---

## Releases

Latest: **v1.2.0** — [GitHub Releases](https://github.com/CaptainZXS/Standalone-Desktop-Remote/releases/latest)

| Asset | What it is |
|---|---|
| [`MediaRemote-Windows.exe`](releases/MediaRemote-Windows.exe) | Standalone Windows receiver (Node.js SEA + embedded Windows Koffi addon + UDP discovery responder + Emby shortcut commands). |
| [`MediaRemote-Android.apk`](releases/MediaRemote-Android.apk) | Signed release APK for the phone (v1.2.0, versionCode 3). |
| [`config.json`](releases/config.json) | Optional receiver settings placed next to the EXE (`bind`, `port`, `pin`). |

**What changed in v1.2.0**

- Added the **Emby Media Server** built-in preset with all 21 Emby keyboard shortcuts.
- Added the **Custom Keybind / Presets** sheet (settings button in the header): choose a preset, customize any action, and save edits per preset. Switching presets never overwrites another preset's custom bindings.
- Added whitelisted receiver commands for **Live TV** (`Ctrl+T`), **TV Guide** (`Ctrl+G`), and **Recordings** (`Ctrl+O`), plus a **Preset shortcuts** panel in the app for the Emby-only actions.
- Rebuilt the **signed release APK** (version `1.2.0`, versionCode `3`) and the standalone Windows receiver EXE.
- Existing **Default Remote** bindings and universal foreground-window key injection are unchanged.

**What changed in v1.1.0**

- The Android app finds the receiver by UDP broadcast discovery on port `8766` and connects automatically.
- The manual **Connect to your PC** setup sheet was removed from the app.
- The receiver EXE includes the discovery responder and reports its TCP port, PIN, version, and dry-run flag.
- The APK became a **signed release build** (previously debug-signed), and the UI reports the active PC window.

---

## 1. Quick start

### On the Windows PC

1. Copy the **`releases`** folder (or at least `MediaRemote-Windows.exe` and `config.json`) to the PC, for example `C:\MediaRemote`.
2. Double-click **`MediaRemote-Windows.exe`**. No Node.js, installer, or terminal setup is required; the Windows runtime and all dependencies are bundled inside the EXE.
3. Keep the black console window open while using the remote. It announces the receiver on UDP `8766`; the Android app scans for it automatically. The console also prints fallback diagnostics:

```text
 Media Remote receiver v1.2.0
 Listening:   0.0.0.0:8765   [Windows SendInput active]
 Discovery:   UDP 8766   [the Android app scans for this receiver automatically]
 Pairing PIN: 1234
 PC address: 192.168.0.101    Port: 8765    PIN: 1234
```

4. On the PC, click the application you want to control so it is the **foreground/active window** (for example a browser with Emby open at `http://192.168.0.101:8096/web/index.html`). Shortcuts are sent to whatever window is active when you press a remote button; the receiver never searches for or activates Emby or any browser for you.
5. If Windows Firewall asks, allow **MediaRemote-Windows.exe** on **Private networks** for **TCP 8765** (control) and **UDP 8766** (discovery). (If you use the source `start.bat` instead, allow **Node.js**.)

Running from source with Node.js 18+ is still supported: install dependencies once with `npm install`, then double-click `start.bat` (or run `npm start`).

### On the Android phone

1. Copy **`releases/MediaRemote-Android.apk`** to the phone and open it, allowing "Install unknown apps" for your file manager if prompted.
   - Or with USB debugging: `adb install -r releases/MediaRemote-Android.apk`
2. Open **Media Remote**.
3. The app scans the local network automatically, finds the receiver, and connects. No PC address, port, or PIN needs to be entered.
   - While scanning, the status pill shows **Scanning** and the target strip says it is looking for the receiver.
   - Tap the **scan button** (top-right refresh icon) or the status pill at any time to rescan.
4. Once connected, the status pill turns green **Connected** and the target strip reports the active foreground window on the PC.
5. Press any control to send its shortcut to the PC.

The phone and PC must be on the same LAN/Wi-Fi. A phone hotspot with the PC connected also works. The app remembers the discovered host, port, and PIN in private WebView storage and reconnects automatically after Wi-Fi blips or when brought back to the foreground; if the receiver's address or PIN changes, the next discovery scan updates the saved connection.

> The pairing PIN is still enforced by the receiver on the WebSocket and HTTP API. The app receives it automatically from the receiver's discovery reply, so there is no PIN field to fill in. Discovery and the PIN are only safe on a trusted private LAN (see [Security model](#security-model-of-the-receiver)).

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
| Scroll up | `PageUp` | Scroll the focused list up |
| Scroll down | `PageDown` | Scroll the focused list down |
| End | `End` | Jump to the end of the list |

The receiver is the single source of truth for shortcuts. Its command whitelist also includes extra IDs for future/alternate use (`nav.backAlt` = `Alt+B`, `play.toggleAlt` = `Ctrl+P`, `play.skipForward` = `Ctrl+Shift+F`, `play.skipBackward` = `Ctrl+Shift+B`, `play.rewindArrow` = `Left`, `play.fastForwardArrow` = `Right`, `chapter.next` = `PageUp`, `chapter.previous` = `PageDown`, `volume.muteAlt` = `M`) and the Emby navigation commands (`nav.liveTv` = `Ctrl+T`, `nav.tvGuide` = `Ctrl+G`, `nav.recordings` = `Ctrl+O`). **Clients can only send command IDs from this whitelist**; they cannot send arbitrary key codes, text, or shell commands.

Notes:

- Windows volume keys (`F8`/`F9`/`F10`) change the **PC's system volume**, independent of which window has focus.
- All other shortcuts go to the **currently active foreground window**, whatever application it is. Focus the app you want to control on the PC before pressing a remote button.
- Emby's browser shortcuts are those of the Emby web client. If a particular browser or app has a conflicting shortcut, the receiver's mapping can be changed centrally in `receiver/src/commands.js` (and tests updated).

### Emby Media Server preset

Open the **Custom Keybind / Presets** sheet with the settings button in the header and choose **Emby Media Server**. Every action below is populated automatically, and the main remote buttons follow the active preset. A **Preset shortcuts** panel appears for the Emby-only actions (Live TV, TV Guide, Recordings, Seek Backward, Seek Forward).

| Action | Windows shortcut |
|---|---|
| Back | `Alt + Left` |
| Forward | `Alt + Right` |
| Home | `Home` |
| Live TV | `Ctrl + T` |
| TV Guide | `Ctrl + G` |
| Recordings | `Ctrl + O` |
| Play / Pause | `Space` |
| Play | `Ctrl + Shift + P` |
| Stop | `Ctrl + Shift + S` |
| Rewind | `Ctrl + Shift + B` |
| Fast Forward | `Ctrl + Shift + F` |
| Seek Backward | `Left Arrow` |
| Seek Forward | `Right Arrow` |
| Previous | `Ctrl + B` |
| Next | `Ctrl + F` |
| Fullscreen | `F` |
| Audio Tracks | `Ctrl + Shift + A` |
| Subtitles | `Ctrl + U` |
| Mute | `F8` |
| Volume Down | `F9` |
| Volume Up | `F10` |

Each action has its own shortcut selector, so every binding remains individually customizable. Edits are saved per preset in private WebView storage and survive app restarts. Switching presets keeps each preset's saved overrides and never removes the **Default Remote** bindings or another preset's custom configuration. The selector offers the receiver's whitelisted shortcuts; the app never sends raw key codes.

The preset is only a shortcut map. It does **not** detect Emby, search for a window, or force-focus an application; every shortcut is injected into whichever window is currently active on the PC.

---

## 3. Files and architecture

```text
releases/
  MediaRemote-Windows.exe              Standalone Windows receiver EXE (bundled Node runtime, Koffi, discovery)
  MediaRemote-Android.apk              Signed release APK (install this on the phone)
  config.json                          Optional receiver settings next to the EXE (bind, port, PIN)
MediaRemote-release.apk                Same signed release APK in the project root
start.bat                              Source launcher (requires Node.js) for double-clicking receiver/server.js
receiver/
  config.json                          Receiver settings for source runs (bind, port, PIN)
  server.js                            HTTP + WebSocket server, auth, status monitor, discovery wiring
  src/commands.js                      Central command whitelist and shortcut table
  src/keycodes.js                      Windows virtual-key tokens + chord compiler
  src/config.js                        Config/env loading and validation
  src/network.js                       LAN-address guard, Origin allowlist, LAN URL discovery
  src/discovery.js                     UDP 8766 LAN discovery responder for the Android app
  src/executor.js                      Serial command queue + error mapping
  src/platform/dry-run.js              Protocol-only receiver (no key injection; for testing)
  src/platform/windows.js              Koffi/FFI SendInput into the active foreground window (no targeting)
  src/platform/index.js                Platform selection
  sea/koffi-shim.cjs                   Extracts the embedded Koffi addon when running as a SEA executable
  sea/sea-entry.cjs                    SEA entry point (calls server.main())
  test/                                node:test unit + protocol + discovery + preset/UI tests
app/
  src/main/java/com/mediaremote/app/MainActivity.kt   Android WebView shell + UDP discovery bridge
  src/main/assets/www/                 index.html, styles.css, keybindings.js, app.js (the entire remote UI)
  src/main/assets/www/keybindings.js   Built-in presets (Default, Emby Media Server), action map, per-preset storage
  src/main/res/                        Theme, colors, launcher icons
  build.gradle.kts                     Android module config + release signing
tools/
  build-receiver-exe.js                Cross-builds releases/MediaRemote-Windows.exe (Node SEA + postject)
package.json                           Receiver scripts/dependencies
```

**Data flow**

```text
Android native shell (MainActivity)
    ──UDP broadcast :8766 {type:"discover", service:"media-remote-receiver"}──▶  receiver discovery responder
    ◀── unicast {type:"receiver", service, version, port, pin, name, dryRun} ──

Android WebView UI
    keybindings.js resolves the active preset + saved overrides → whitelisted command ID
    ──WebSocket ws://PC:8765/ws──▶  receiver
             auth {pin}  ──▶  ready {version, dryRun, target, commands}
             command {id, command}  ──▶  windows.js
                                           └─ SendInput(shortcut key events) → active foreground window
             result {id, ok, target}  ◀──
```

The UI is served by `MainActivity` from a virtual `http://appassets.local` origin (assets are intercepted in `shouldInterceptRequest`). This gives the page a normal web origin so it can open a LAN WebSocket without `file://` or mixed-content restrictions. External navigation is blocked; only the bundled remote page loads. `MainActivity` exposes a small `AndroidRemote` JavaScript bridge with `startDiscovery()`/`stopDiscovery()`; the WebView cannot send UDP itself, so the native shell performs the broadcast scan and calls `window.__remoteOnDiscovery(json)` with the results.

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
| `bind` | `0.0.0.0` | Network interface to listen on. Keep `0.0.0.0` for phone access. `127.0.0.1` restricts the receiver to the PC itself and disables LAN discovery. |
| `port` | `8765` | TCP port for HTTP + WebSocket. The Android app learns this port from the discovery reply, so no app change is needed. |
| `pin` | `1234` | Pairing PIN required for status and commands. The Android app receives it automatically from the discovery reply; change it if you also use direct HTTP/WebSocket clients. |

LAN discovery always uses **UDP 8766** (not configurable in `config.json`). The receiver answers discovery probes on `0.0.0.0:8766` unless `bind` is loopback, and advertises the configured TCP `port`, `pin`, version, hostname, and dry-run flag.

There is no target-window setting: commands always go to the active foreground window. Legacy `targetWindowTitle` / `targetProcess` keys left in an old config file are ignored safely.

Environment variables override the file: `MEDIA_REMOTE_BIND`, `MEDIA_REMOTE_PORT`, `MEDIA_REMOTE_PIN`, `MEDIA_REMOTE_DRY_RUN=1`, and `MEDIA_REMOTE_CONFIG` (alternate config file path). `--dry-run` on the command line also enables dry-run mode for source runs.

**Dry-run mode** (for checking the phone-to-PC link without injecting keys):

```bat
npm run start:dry
```

In dry-run, the receiver speaks the full protocol and records commands, but never calls `SendInput`. The Android app shows a **DRY-RUN** warning in the target strip and on connect.

---

## 5. LAN addresses, firewall, and pairing

- The receiver answers UDP discovery on port `8766` and replies with its TCP port, version, hostname, pairing PIN, and dry-run flag. The Android app scans for it automatically and uses the reply's source address as the PC's LAN address.
- If the PC has multiple addresses (Wi-Fi/Ethernet/VPN/WSL/Hyper-V), the app uses the address that answered the scan. The console prints every non-loopback IPv4 address it finds as a fallback diagnostic.
- If the phone cannot find or reach the PC:
  1. Confirm both devices are on the same Wi-Fi/LAN and that the router has **AP/client isolation disabled** (guest Wi-Fi often blocks phone-to-PC traffic and broadcasts).
  2. On Windows, allow **MediaRemote-Windows.exe** (or **Node.js** when using `start.bat`) through **Windows Defender Firewall → Allow an app → Private networks** for **TCP 8765** and **UDP 8766**.
  3. Check the receiver console is still open and says `RUNNING` on `0.0.0.0:8765` with `Discovery: UDP 8766`.
  4. Tap the **scan button** (top-right) or the status pill in the app to rescan.
- **Do not port-forward** the receiver to the internet and do not put it on a public network. It is designed for a trusted home LAN.
- The Android app keeps its last discovered connection locally and reconnects automatically. There is no settings sheet or manual address/port/PIN form; tapping the scan button always starts a fresh discovery scan.

### Security model of the receiver

- Binds to the LAN by default, but rejects HTTP requests and WebSocket upgrades from non-loopback/non-private (RFC 1918 / link-local / IPv6 ULA) addresses.
- Answers UDP discovery probes only from loopback/private addresses, only for the expected discovery service message, with a small per-sender rate limit. The reply includes the pairing PIN so the app can auto-pair.
- Requires the pairing PIN on the WebSocket (`auth` message) and on `GET /api/status` and `POST /api/command` (`X-Pairing-Pin` header, or `Authorization: Bearer <pin>`), using constant-time comparison. `/api/health` is unauthenticated and returns only service status, version, platform, dry-run flag, and whether a foreground window is currently reported.
- Only accepts predefined command IDs from `receiver/src/commands.js`. Unknown IDs, wrong shapes, oversized JSON, binary frames, and unknown message types are rejected.
- Serializes commands in a bounded queue; returns `QUEUE_BUSY` or `RATE_LIMITED` rather than flooding Windows.
- Restricts browser origins to the Android app's virtual origin (`http://appassets.local` / `https://appassets.local`) and localhost; non-browser clients (tests, curl) send no `Origin` header.
- On Windows, injects whitelisted shortcuts through `SendInput` into the **currently active foreground window** — whichever application, browser, website, or media player has focus. The receiver never searches for Emby, matches browser titles/processes, or force-focuses any window. `GetForegroundWindow()` is read only to report status. Key-up events for every key in a chord are always sent, with forced releases on partial failure and on shutdown.
- A held command from the phone is bounded by the client's pending-command cap and timeouts; the receiver's whitelist contains no dangerous OS shortcuts (no `Alt+F4`, no `Win` key, no shell/exec).

The PIN and traffic are transmitted in cleartext over the local network (UDP discovery, HTTP, WebSocket; no TLS), and the discovery reply hands the PIN to any local device that asks. That is intentional for a zero-setup LAN appliance; use it only on a home/private network you trust. For a higher-security setup, keep the receiver on a trusted private network behind your router's firewall and do not expose ports `8765`/`8766` to the internet.

---

## 6. API summary (receiver)

Base URL: `http://<PC-LAN-IP>:8765`

| Endpoint | Auth | Description |
|---|---|---|
| `GET /` | none | JSON service banner. |
| `GET /api/health` | none | `{ ok, service, version, platform, dryRun, targetDetected }`. Diagnostic endpoint; `targetDetected` is informational foreground-window status. |
| `GET /api/status` | PIN | `{ ok, service, version, target, commands }` where `target = { detected, title, process, minimized, focused }` describes the current foreground window (informational only) and `commands[id] = { label, shortcut }`. |
| `POST /api/command` | PIN | Body `{ "command": "<whitelisted id>" }`. Returns `{ ok, command, label, shortcut, target }` on success; on failure `{ ok:false, code, message, target? }` with an appropriate HTTP status (`400` bad/unknown command, `429` busy/rate limited, `500` injection failed). Commands are never blocked by target-window detection. |

**UDP LAN discovery**: broadcast/unicast to port `8766`

- Request: `{ "type": "discover", "service": "media-remote-receiver", "client": "android-webview", "version": "1.2.0" }`
- Reply (unicast to the sender): `{ "type": "receiver", "service": "media-remote-receiver", "version": "1.2.0", "port": 8765, "pin": "1234", "name": "<hostname>", "platform": "win32", "dryRun": false }`
- Only requests from loopback/private addresses with the matching `type` and `service` are answered. Replies are rate-limited per sender.

**WebSocket**: `ws://<PC-LAN-IP>:8765/ws`

1. Server sends `{ type: 'hello', service, version, pinRequired: true, dryRun }`.
2. Client sends `{ type: 'auth', pin, client: 'android-webview', version: '1.2.0' }` within 6 seconds.
   - Success: `{ type: 'ready', service, version, dryRun, target, commands }`.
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

The test suite (`receiver/test/commands.test.js`, `receiver/test/server.test.js`, `receiver/test/windows-platform.test.js`, `receiver/test/discovery.test.js`, `receiver/test/presets.test.js`, `receiver/test/app-ui.test.js`) checks:

- every required shortcut is present in the central command map with the exact key tokens and display text;
- every command compiles to balanced down/up events with modifiers released last, plus fail-safe release/shutdown events;
- `INPUT` conversion sets keyboard type, extended-key, and key-up flags;
- config validation and LAN/Origin guards;
- UDP discovery replies with the receiver port/PIN/version/dry-run flag, reports dry-run mode, and ignores malformed or unrelated UDP packets;
- HTTP health/status/command behavior, CORS/preflight, PIN auth, unknown/invalid commands, malformed JSON, and oversized bodies;
- WebSocket auth success/failure/close code, origin/path rejection, ready catalog, all commands executing in order, unknown command rejection, status/ping, and commands still executing when foreground-window status is unavailable (no target-detection gate);
- repeated commands complete serially in the dry-run receiver;
- the **Emby Media Server** preset exists with all 21 required shortcuts, each resolving to a receiver command with the exact key tokens;
- individual edits persist per preset across reloads, switching presets preserves each preset's custom bindings, and unknown/future profile data is not discarded;
- the WebView UI harness verifies the preset selector, automatic population of every action, individual editing, persistence across restart, switching isolation, hint updates, and that mapped command IDs (including the Emby rewind/seek bindings) are sent to the receiver.

The Koffi FFI `INPUT` layout and `SendInput` array ABI were also validated against a C shared library on the build host: `sizeof(INPUT) = 40`, union offset `8`, and parsed key events match the expected virtual keys/flags on 64-bit.

### What could not be run on this Linux build host

- **Actual Windows `SendInput` into the focused application** and the Windows firewall prompt require Windows. `MediaRemote-Windows.exe` was cross-built on Linux as a Node.js SEA executable with the Koffi Windows addon embedded. The PE architecture (`x64`), embedded `NODE_SEA_BLOB`, embedded Windows Koffi binary, and discovery strings were verified, and an equivalent Linux SEA (same JS bundle + Linux Koffi addon) was run end-to-end to verify discovery, HTTP, WebSocket auth, command execution, and the Koffi asset shim. The Windows injection path must still be exercised on your PC: run `MediaRemote-Windows.exe`, focus the app you want to control, and tap **Play/Pause** to confirm. (The EXE is unsigned, so Windows SmartScreen may ask you to confirm **More info → Run anyway**.)
- **A physical Android phone on the same Wi-Fi as the PC** was not available. The signed release APK was built, verified with `apksigner` (`CN=Media Remote`), and inspected (`aapt2` badging, assets packaged, version 1.2.0). The receiver protocol and discovery were tested end-to-end over localhost; install the APK and test on your LAN.

### Building from source

Requirements: JDK 17, Android SDK with platform 36 and build-tools 35.0.0 (the build host used `/root/android-sdk`), Gradle 8.14.3+ (the project has no wrapper; use an installed `gradle`). Node.js 18+ for the receiver; Node.js 24.x for building the standalone receiver EXE.

```bash
# Signed release APK
gradle assembleRelease
# -> app/build/outputs/apk/release/app-release.apk
cp app/build/outputs/apk/release/app-release.apk releases/MediaRemote-Android.apk
cp app/build/outputs/apk/release/app-release.apk MediaRemote-release.apk
```

Release signing uses a local `keystore.properties` (ignored by git) and a keystore file (also ignored):

```properties
storeFile=keystore/mediaremote-release.jks
storePassword=<password>
keyAlias=mediaremote
keyPassword=<password>
```

If `keystore.properties` is absent, the release build falls back to the Android debug key so a fresh clone still produces a signed APK. If the Gradle daemon runs out of metaspace on a low-memory host, raise it:

```bash
gradle assembleRelease -Dorg.gradle.jvmargs="-Xmx2048m -XX:MaxMetaspaceSize=1024m -Dfile.encoding=UTF-8"
```

```bash
# Standalone Windows receiver EXE (cross-build on Linux; downloads Node.js win-x64 + Koffi win-x64)
npm install
node tools/build-receiver-exe.js
# -> releases/MediaRemote-Windows.exe

# Local Linux SEA for verification (not committed)
node tools/build-receiver-exe.js --linux
# -> build-cache/MediaRemote-Linux
```

The EXE build bundles `receiver/server.js`, `express`, `ws`, and `receiver/src/discovery.js` with esbuild, embeds the Windows Koffi native addon as a SEA asset, and injects the SEA blob into the official Node.js v24.19.0 `node.exe` with `postject`. The Koffi shim extracts the addon under `%LOCALAPPDATA%\MediaRemote\runtime` at runtime.

---

## 8. Troubleshooting

| Symptom | Check |
|---|---|
| **Offline / receiver not found** | Receiver window open? Phone and PC on the same LAN? Windows Firewall allows **TCP 8765** and **UDP 8766** on Private networks? AP/client isolation disabled on the router? Tap the scan button or status pill to rescan. |
| **"Pairing rejected"** | The app automatically rescans after a pairing failure. Check `pin` in `receiver/config.json`; the app uses the PIN from the discovery reply. If a saved connection is stale, tap the scan button. |
| **Keys go to the wrong application** | The receiver injects into whatever window is active on the PC when the command arrives. Click the intended application/browser on the PC first, then press the remote button. The receiver does not detect, search for, or focus Emby or any other window. |
| **Connected, but no target shown in the app** | The status strip is informational and reports the foreground window; if Windows did not report one, commands are still sent to the active window. |
| **App shows DRY-RUN** | You started the receiver with `--dry-run` / `npm run start:dry`. Start it normally via `start.bat` or `npm start` on Windows. |
| **Nothing happens on Windows** | Confirm the PC is actually Windows (the non-dry-run receiver only runs on Windows) and that the intended app is focused. The receiver console logs commands such as `[cmd] play.toggle (Space) -> active window (chrome.exe)`. If the console shows an error, that is the message to troubleshoot. |
| **App stays on "Scanning"** | UDP discovery is blocked or the receiver is bound to loopback. Allow UDP `8766` on Private networks, set `"bind": "0.0.0.0"` in `config.json`, and confirm the console says `Discovery: UDP 8766`. |
| **Phone can reach internet but not the PC** | Many guest/office Wi-Fi networks block client-to-client traffic and broadcasts. Use a home Wi-Fi network or a phone hotspot with the PC joined to it. |

## 9. Scope / limitations

- Android-only remote UI; Windows hosts the console receiver as a standalone unsigned EXE (`releases/MediaRemote-Windows.exe`) with no installer, tray app, or Electron UI.
- No accounts, database, cloud relay, or internet mode; commands work only on the local network.
- Keyboard shortcuts are delivered to the focused application's own shortcut handling (for example the Emby web client in a browser). The receiver does not call Emby's server API or target a particular window.
- Preset bindings are stored locally in private WebView storage on the phone and are not synced between devices. The Custom Keybind selector chooses from the receiver's whitelisted shortcuts; it does not send arbitrary raw key codes.
- Windows `F8`/`F9`/`F10` control system volume/mute, not Emby's in-page player volume slider.
- HTTP/WebSocket/UDP discovery LAN traffic is not TLS-encrypted, and the discovery reply includes the pairing PIN so the app can pair automatically. Use only on a trusted private network.
- The release APK is signed with a locally held release key (not committed); if you publish updates, keep that keystore safe so Android can upgrade the installed app in place.
