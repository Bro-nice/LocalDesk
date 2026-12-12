package com.localdesk.app

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.zxing.integration.android.IntentIntegrator

class MainActivity : AppCompatActivity() {

    private lateinit var serverInput: EditText
    private lateinit var codeInput: EditText
    private lateinit var tokenInput: EditText
    private lateinit var h264Toggle: CheckBox
    private lateinit var statusText: TextView

    private val projectionLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            if (result.resultCode == RESULT_OK && result.data != null) {
                val server = serverInput.text.toString().trim()
                val code = codeInput.text.toString().trim().uppercase().ifEmpty { "LOCALDESK" }
                val token = tokenInput.text.toString().trim()
                savePrefs(server, code, token)
                val svc = Intent(this, ScreenShareService::class.java).apply {
                    putExtra(ScreenShareService.EXTRA_RESULT_CODE, result.resultCode)
                    putExtra(ScreenShareService.EXTRA_DATA_INTENT, result.data)
                    putExtra(ScreenShareService.EXTRA_SERVER_URL, server)
                    putExtra(ScreenShareService.EXTRA_ROOM_CODE, code)
                    putExtra(ScreenShareService.EXTRA_SESSION_TOKEN, token)
                    putExtra(ScreenShareService.EXTRA_PREFER_H264, h264Toggle.isChecked)
                }
                ContextCompat.startForegroundService(this, svc)
                statusText.text = "Encrypted E2EE live screen sharing active · Session $code"
            } else {
                statusText.text = "Screen capture permission cancelled."
            }
        }

    private val qrLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val scanResult = IntentIntegrator.parseActivityResult(result.resultCode, result.data)
            val raw = scanResult?.contents?.trim() ?: return@registerForActivityResult
            try {
                val uri = Uri.parse(raw)
                val params = extractPairingParams(uri)
                val serverParam = params["server"]
                val origin = when {
                    !serverParam.isNullOrBlank() -> serverParam
                    (uri.scheme == "http" || uri.scheme == "https") && !uri.host.isNullOrBlank() -> {
                        val portPart = if (uri.port > 0) ":${uri.port}" else ""
                        "${uri.scheme}://${uri.host}$portPart"
                    }
                    else -> ""
                }
                val code = params["code"]
                val token = params["token"]
                if (origin.isNotBlank()) serverInput.setText(origin)
                if (!code.isNullOrBlank()) codeInput.setText(code.uppercase())
                if (!token.isNullOrBlank()) tokenInput.setText(token)
                savePrefs(
                    serverInput.text.toString().trim(),
                    codeInput.text.toString().trim(),
                    tokenInput.text.toString().trim()
                )
                statusText.text = "QR scanned! E2EE key ready — tap Start Full Screen Mirror."
            } catch (_: Throwable) {
                codeInput.setText(raw.uppercase())
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 101)
        }

        val prefs = getSharedPreferences("localdesk_prefs", MODE_PRIVATE)

        val root = ScrollView(this)
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 64, 48, 64)
        }

        val title = TextView(this).apply {
            text = "LocalDesk Native Android"
            textSize = 22f
            setPadding(0, 0, 0, 12)
        }
        statusText = TextView(this).apply {
            text = if (ScreenShareService.isSharing) {
                "E2EE screen sharing active (notification pinned)."
            } else {
                "Ready · Scan desktop QR to fill Server URL, Code & E2EE Token automatically."
            }
            textSize = 13f
            setPadding(0, 0, 0, 28)
        }

        serverInput = EditText(this).apply {
            hint = "Laptop URL (e.g. https://... or http://192.168.44.1:3000)"
            setText(prefs.getString("server_url", "http://192.168.44.1:3000"))
        }
        codeInput = EditText(this).apply {
            hint = "Pairing Code (e.g. K7M9-P4X2)"
            setText(prefs.getString("room_code", ""))
        }
        tokenInput = EditText(this).apply {
            hint = "Session E2EE Token (filled automatically by QR scan)"
            setText(prefs.getString("session_token", ""))
        }
        h264Toggle = CheckBox(this).apply {
            text = "Use Hardware H.264 Stream (60fps low bandwidth)"
            isChecked = true
        }

        val scanBtn = Button(this).apply {
            text = "Scan Desktop QR Code"
            setOnClickListener {
                val integrator = IntentIntegrator(this@MainActivity).apply {
                    setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
                    setPrompt("Point camera at LocalDesk Desktop QR")
                    setBeepEnabled(false)
                }
                qrLauncher.launch(integrator.createScanIntent())
            }
        }

        val shareBtn = Button(this).apply {
            text = "Start Full Screen Mirror (E2EE)"
            setOnClickListener { confirmAntiScamThenCapture() }
        }

        val stopBtn = Button(this).apply {
            text = "Stop Screen Sharing"
            setOnClickListener {
                startService(
                    Intent(this@MainActivity, ScreenShareService::class.java).apply {
                        action = ScreenShareService.ACTION_STOP
                    }
                )
                statusText.text = "Stopped screen sharing."
            }
        }

        val touchBtn = Button(this).apply {
            text = "Enable Remote Touch (Accessibility)"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }
        }

        val notifBtn = Button(this).apply {
            text = "Enable Live Alerts Sync (Notifications)"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            }
        }

        val smartViewBtn = Button(this).apply {
            text = "Open Smart View / Wireless Display"
            setOnClickListener { openSmartViewSettings() }
        }

        val btBtn = Button(this).apply {
            text = "Bluetooth & Tethering Settings"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
            }
        }

        val wipeBtn = Button(this).apply {
            text = "Delete All Saved Pairing Data"
            setOnClickListener {
                getSharedPreferences("localdesk_prefs", MODE_PRIVATE).edit().clear().apply()
                serverInput.setText("")
                codeInput.setText("")
                tokenInput.setText("")
                Toast.makeText(this@MainActivity, "All LocalDesk data deleted.", Toast.LENGTH_SHORT).show()
            }
        }

        col.addView(title)
        col.addView(statusText)
        col.addView(serverInput)
        col.addView(codeInput)
        col.addView(tokenInput)
        col.addView(h264Toggle)
        col.addView(scanBtn)
        col.addView(shareBtn)
        col.addView(stopBtn)
        col.addView(touchBtn)
        col.addView(notifBtn)
        col.addView(smartViewBtn)
        col.addView(btBtn)
        col.addView(wipeBtn)
        root.addView(col)
        setContentView(root)
        handlePairingIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handlePairingIntent(intent)
    }

    private fun extractPairingParams(uri: Uri): Map<String, String> {
        val out = mutableMapOf<String, String>()
        val keys = listOf("server", "code", "token")
        for (k in keys) {
            val v = uri.getQueryParameter(k)?.trim()
            if (!v.isNullOrEmpty()) out[k] = v
        }
        val frag = uri.fragment?.trim()?.trimStart('?')
        if (!frag.isNullOrEmpty()) {
            val fragUri = Uri.parse("http://localhost/?$frag")
            for (k in keys) {
                val v = fragUri.getQueryParameter(k)?.trim()
                if (!v.isNullOrEmpty()) out[k] = v
            }
        }
        return out
    }

    private fun handlePairingIntent(incoming: Intent?) {
        val data: Uri = incoming?.data ?: return
        val params = extractPairingParams(data)
        val serverParam = params["server"]
        val codeParam = params["code"]?.uppercase()
        val tokenParam = params["token"]

        val resolvedServer = if (!serverParam.isNullOrEmpty()) {
            serverParam
        } else if (data.scheme == "http" || data.scheme == "https") {
            val portPart = if (data.port > 0) ":${data.port}" else ""
            "${data.scheme}://${data.host}$portPart"
        } else {
            ""
        }

        if (resolvedServer.isNotEmpty()) serverInput.setText(resolvedServer)
        if (!codeParam.isNullOrEmpty()) codeInput.setText(codeParam)
        if (!tokenParam.isNullOrEmpty()) tokenInput.setText(tokenParam)

        if (resolvedServer.isNotEmpty() || !codeParam.isNullOrEmpty()) {
            savePrefs(
                serverInput.text.toString().trim(),
                codeInput.text.toString().trim(),
                tokenInput.text.toString().trim()
            )
            statusText.text = "Paired from deep link! Tap Start Full Screen Mirror to cast."
        }
    }

    private fun openSmartViewSettings() {
        val candidates = listOf(
            Intent().setComponent(
                ComponentName(
                    "com.samsung.android.smartmirroring",
                    "com.samsung.android.smartmirroring.CastingActivity"
                )
            ),
            Intent("com.samsung.wfd.LAUNCH_WFD_PICKER_DLG"),
            Intent(Settings.ACTION_CAST_SETTINGS),
            Intent("android.settings.WIFI_DISPLAY_SETTINGS")
        )
        for (candidate in candidates) {
            try {
                startActivity(candidate)
                return
            } catch (_: ActivityNotFoundException) {
            } catch (_: SecurityException) {
            }
        }
        Toast.makeText(
            this,
            "Open Quick Settings -> Smart View / Cast to connect wirelessly.",
            Toast.LENGTH_SHORT
        ).show()
    }

    private fun confirmAntiScamThenCapture() {
        val url = serverInput.text.toString().trim()
        val tok = tokenInput.text.toString().trim()
        if (url.isEmpty() || tok.isEmpty()) {
            Toast.makeText(
                this,
                "Scan Desktop QR or enter Server URL + E2EE Token first.",
                Toast.LENGTH_SHORT
            ).show()
            return
        }
        AlertDialog.Builder(this)
            .setTitle("Security & Anti-Scam Warning")
            .setMessage(
                "You are about to share your entire Android screen. Never share your screen, banking apps, passwords, or OTP codes with strangers, unknown callers, or fake support agents."
            )
            .setNegativeButton("Cancel", null)
            .setPositiveButton("I Trust This Device — Share") { _, _ ->
                val mgr = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                projectionLauncher.launch(mgr.createScreenCaptureIntent())
            }
            .show()
    }

    private fun savePrefs(server: String, code: String, token: String) {
        getSharedPreferences("localdesk_prefs", MODE_PRIVATE)
            .edit()
            .putString("server_url", server)
            .putString("room_code", code)
            .putString("session_token", token)
            .apply()
    }
}
