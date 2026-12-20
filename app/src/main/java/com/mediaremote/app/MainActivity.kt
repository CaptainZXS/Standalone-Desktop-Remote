package com.mediaremote.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.ApplicationInfo
import android.content.res.AssetManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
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
import java.io.ByteArrayInputStream

/**
 * Single-activity Android WebView shell.
 *
 * The entire remote-control UI lives in app/src/main/assets/www and is served to the
 * WebView through a virtual http://appassets.local origin. That gives the page a normal
 * web origin, so its WebSocket connection to the Windows receiver on the LAN is not
 * blocked as a file:// or mixed-content request. No UI or commands live in native code;
 * native code only hosts the WebView and handles the Android back button while a sheet
 * is open.
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView

    @Volatile
    private var overlayOpen: Boolean = false

    private inner class BackBridge {
        @JavascriptInterface
        fun setOverlayOpen(open: Boolean) {
            overlayOpen = open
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
            addJavascriptInterface(BackBridge(), "AndroidRemote")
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

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    @Deprecated("Deprecated in Android API 33; still used for API 24-32 and app back handling")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (overlayOpen) {
            webView.evaluateJavascript(
                "window.__remoteCloseOverlay && window.__remoteCloseOverlay();",
                null
            )
        } else {
            super.onBackPressed()
        }
    }

    override fun onDestroy() {
        webView.removeJavascriptInterface("AndroidRemote")
        webView.loadUrl("about:blank")
        webView.destroy()
        super.onDestroy()
    }

    private companion object {
        const val VIRTUAL_HOST = "appassets.local"
    }
}
