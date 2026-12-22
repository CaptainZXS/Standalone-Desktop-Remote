package com.mediaremote.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.ApplicationInfo
import android.content.res.AssetManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.net.StandardProtocolFamily
import java.nio.channels.DatagramChannel
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Single-activity Android WebView shell.
 *
 * The entire remote-control UI lives in app/src/main/assets/www and is served to the
 * WebView through a virtual http://appassets.local origin. That gives the page a normal
 * web origin, so its WebSocket connection to the Windows receiver on the LAN is not
 * blocked as a file:// or mixed-content request. Native code only hosts the WebView and
 * performs UDP LAN discovery for the receiver; all UI and command logic stays in assets.
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private val discoveryRunning = AtomicBoolean(false)

    @Volatile
    private var destroyed: Boolean = false

    private inner class RemoteBridge {
        @JavascriptInterface
        fun startDiscovery() {
            if (destroyed) return
            if (!discoveryRunning.compareAndSet(false, true)) return
            Thread({ runDiscovery() }, "media-remote-discovery").start()
        }

        @JavascriptInterface
        fun stopDiscovery() {
            discoveryRunning.set(false)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            window.statusBarColor = Color.parseColor("#070A0F")
            window.navigationBarColor = Color.parseColor("#070A0F")
        }

        webView = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#070A0F"))
            overScrollMode = View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                javaScriptCanOpenWindowsAutomatically = false
                setSupportMultipleWindows(false)
                allowFileAccess = false
                allowContentAccess = false
                builtInZoomControls = false
                displayZoomControls = false
                setSupportZoom(false)
                useWideViewPort = true
                loadWithOverviewMode = false
                mediaPlaybackRequiresUserGesture = true
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                cacheMode = WebSettings.LOAD_DEFAULT
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    safeBrowsingEnabled = false
                }
            }
            // The remote UI is local, intentionally self-contained and never navigates away.
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    val uri = Uri.parse(request.url?.toString() ?: return null)
                    if (uri.host != VIRTUAL_HOST) return null
                    return serveAsset(uri.path ?: "/")
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean {
                    val url = request.url?.toString() ?: return true
                    return !url.startsWith("http://$VIRTUAL_HOST/")
                }

                override fun onRenderProcessGone(
                    view: WebView?,
                    detail: RenderProcessGoneDetail?
                ): Boolean {
                    // Recover cleanly if Android kills the WebView renderer for memory.
                    view?.destroy()
                    recreate()
                    return true
                }
            }
            addJavascriptInterface(RemoteBridge(), "AndroidRemote")
        }

        setContentView(webView)

        val debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (debuggable) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        webView.loadUrl("http://$VIRTUAL_HOST/index.html")
    }

    private fun serveAsset(path: String): WebResourceResponse {
        val relative = when {
            path.isEmpty() || path == "/" -> "index.html"
            else -> path.removePrefix("/")
        }

        if (relative.contains("..") || relative.startsWith("/")) {
            return notFound()
        }

        val assetPath = "www/$relative"
        val mime = when (relative.substringAfterLast('.', "").lowercase()) {
            "html" -> "text/html"
            "css" -> "text/css"
            "js" -> "application/javascript"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "webp" -> "image/webp"
            "ico" -> "image/x-icon"
            "json" -> "application/json"
            else -> "application/octet-stream"
        }
        val encoding = if (mime.startsWith("text/") || mime == "application/javascript" ||
            mime == "application/json" || mime == "image/svg+xml"
        ) "utf-8" else null

        return try {
            val stream = assets.open(assetPath, AssetManager.ACCESS_STREAMING)
            WebResourceResponse(mime, encoding, 200, "OK", noStoreHeaders(), stream)
        } catch (e: Exception) {
            notFound()
        }
    }

    private fun notFound(): WebResourceResponse {
        return WebResourceResponse(
            "text/plain",
            "utf-8",
            404,
            "Not Found",
            noStoreHeaders(),
            ByteArrayInputStream(ByteArray(0))
        )
    }

    private fun noStoreHeaders(): Map<String, String> = mapOf(
        "Cache-Control" to "no-store",
        "X-Content-Type-Options" to "nosniff"
    )

    // -----------------------------------------------------------------
    // LAN discovery (UDP broadcast to the Windows receiver)
    // -----------------------------------------------------------------

    private fun buildBroadcastTargets(): List<InetAddress> {
        val targets = LinkedHashSet<InetAddress>()
        try {
            targets.add(InetAddress.getByName("255.255.255.255"))
        } catch (e: Exception) {
            // Continue with interface broadcast addresses.
        }
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces != null && interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                try {
                    if (!iface.isUp || iface.isLoopback) continue
                    for (interfaceAddress in iface.interfaceAddresses) {
                        val address = interfaceAddress.address
                        if (address is Inet4Address) {
                            val broadcast = interfaceAddress.broadcast
                            if (broadcast != null) targets.add(broadcast)
                        }
                    }
                } catch (e: Exception) {
                    // Skip a broken interface and try the rest.
                }
            }
        } catch (e: Exception) {
            // No interfaces available; the limited broadcast may still work.
        }
        return targets.toList()
    }

    private fun parseDiscoveryResponse(packet: DatagramPacket): JSONObject? {
        val text = String(packet.data, packet.offset, packet.length, Charsets.UTF_8)
        val json = try {
            JSONObject(text)
        } catch (e: Exception) {
            return null
        }
        if (json.optString("type") != "receiver") return null
        if (json.optString("service") != DISCOVERY_SERVICE) return null

        val port = json.optInt("port", 0)
        val pin = json.optString("pin", "")
        if (port !in 1..65535 || pin.isEmpty()) return null

        val address = packet.address ?: return null
        val rawHost = address.hostAddress?.substringBefore('%') ?: return null
        val host = if (rawHost.startsWith("::ffff:", ignoreCase = true)) {
            rawHost.substring(7)
        } else {
            rawHost
        }
        if (host.isEmpty()) return null

        return JSONObject()
            .put("host", host)
            .put("port", port)
            .put("pin", pin)
            .put("name", json.optString("name", ""))
            .put("version", json.optString("version", ""))
            .put("dryRun", json.optBoolean("dryRun", false))
    }

    private fun deliverDiscovery(json: String) {
        if (destroyed) return
        runOnUiThread {
            if (destroyed) return@runOnUiThread
            try {
                webView.evaluateJavascript(
                    "window.__remoteOnDiscovery && window.__remoteOnDiscovery(" +
                        JSONObject.quote(json) + ");",
                    null
                )
            } catch (e: Exception) {
                // The WebView may be tearing down.
            }
        }
    }

    private fun runDiscovery() {
        var socket: DatagramSocket? = null
        try {
            val targets = buildBroadcastTargets()
            if (targets.isEmpty()) {
                deliverDiscovery("[]")
                return
            }

            val request = JSONObject()
                .put("type", "discover")
                .put("service", DISCOVERY_SERVICE)
                .put("client", "android-webview")
                .put("version", "1.1.0")
                .toString()
            val payload = request.toByteArray(Charsets.UTF_8)

            val sock = try {
                // Prefer an explicit IPv4 socket so broadcasts and reply addresses stay in IPv4.
                DatagramChannel.open(StandardProtocolFamily.INET).socket().also { bound ->
                    bound.bind(InetSocketAddress(InetAddress.getByName("0.0.0.0"), 0))
                }
            } catch (e: Exception) {
                DatagramSocket()
            }
            sock.broadcast = true
            sock.soTimeout = 250
            socket = sock

            val results = LinkedHashMap<String, JSONObject>()
            val deadline = SystemClock.elapsedRealtime() + DISCOVERY_TIMEOUT_MS
            var nextSend = 0L
            var firstFoundAt = 0L

            while (discoveryRunning.get() && SystemClock.elapsedRealtime() < deadline) {
                val now = SystemClock.elapsedRealtime()
                if (now >= nextSend) {
                    for (address in targets) {
                        try {
                            sock.send(DatagramPacket(payload, payload.size, address, DISCOVERY_PORT))
                        } catch (e: Exception) {
                            // Try the remaining interfaces.
                        }
                    }
                    nextSend = now + DISCOVERY_BURST_INTERVAL_MS
                }

                val buffer = ByteArray(2048)
                val packet = DatagramPacket(buffer, buffer.size)
                try {
                    sock.receive(packet)
                } catch (e: SocketTimeoutException) {
                    if (firstFoundAt > 0L &&
                        SystemClock.elapsedRealtime() - firstFoundAt >= DISCOVERY_GRACE_MS
                    ) {
                        break
                    }
                    continue
                } catch (e: Exception) {
                    break
                }

                val parsed = parseDiscoveryResponse(packet) ?: continue
                val host = parsed.optString("host", "")
                val port = parsed.optInt("port", 0)
                if (host.isNotEmpty() && port in 1..65535) {
                    results["$host:$port"] = parsed
                    if (firstFoundAt == 0L) firstFoundAt = SystemClock.elapsedRealtime()
                }
            }

            val array = JSONArray()
            for (item in results.values) array.put(item)
            deliverDiscovery(array.toString())
        } catch (e: Exception) {
            deliverDiscovery("[]")
        } finally {
            try {
                socket?.close()
            } catch (e: Exception) {
                // Already closed.
            }
            discoveryRunning.set(false)
        }
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        destroyed = true
        discoveryRunning.set(false)
        webView.removeJavascriptInterface("AndroidRemote")
        webView.loadUrl("about:blank")
        webView.destroy()
        super.onDestroy()
    }

    private companion object {
        const val VIRTUAL_HOST = "appassets.local"
        const val DISCOVERY_SERVICE = "media-remote-receiver"
        const val DISCOVERY_PORT = 8766
        const val DISCOVERY_TIMEOUT_MS = 2500L
        const val DISCOVERY_GRACE_MS = 350L
        const val DISCOVERY_BURST_INTERVAL_MS = 450L
    }
}
