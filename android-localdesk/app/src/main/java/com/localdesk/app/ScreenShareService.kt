package com.localdesk.app

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.DisplayMetrics
import android.view.Surface
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import javax.crypto.SecretKey

/**
 * Foreground MediaProjection service streaming E2EE (AES-256-GCM) hardware H.264 (or JPEG fallback)
 * display frames to LocalDesk Desktop while displaying a persistent active-sharing notification.
 */
class ScreenShareService : Service() {

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var mediaCodec: MediaCodec? = null
    private var inputSurface: Surface? = null
    private var imageReader: ImageReader? = null
    private var captureThread: HandlerThread? = null
    private var captureHandler: Handler? = null
    private var encoderThread: Thread? = null
    private var webSocket: WebSocket? = null
    private var aesKey: SecretKey? = null
    private var lastFrameMs: Long = 0L
    private var currentW: Int = 720
    private var currentH: Int = 1280
    private var currentDensity: Int = DisplayMetrics.DENSITY_HIGH
    private var currentRawW: Int = 1080
    private var currentRawH: Int = 2400
    private var activeServerUrl: String = ""
    private var activeRoomCode: String = ""
    private var activeSessionToken: String = ""
    private var reconnectAttempt: Int = 0
    private var wsReconnectHandler: Handler? = null
    @Volatile
    private var usingJpegFallback: Boolean = false

    private val client = OkHttpClient.Builder()
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(15, TimeUnit.SECONDS)
        .build()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopAllAndFinish()
            return START_NOT_STICKY
        }

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
            ?: Activity.RESULT_CANCELED
        @Suppress("DEPRECATION")
        val dataIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent?.getParcelableExtra(EXTRA_DATA_INTENT, Intent::class.java)
        } else {
            intent?.getParcelableExtra(EXTRA_DATA_INTENT)
        }
        val serverWsUrl = intent?.getStringExtra(EXTRA_SERVER_URL) ?: return START_NOT_STICKY
        val roomCode = intent.getStringExtra(EXTRA_ROOM_CODE) ?: "LOCALDESK"
        val sessionToken = intent.getStringExtra(EXTRA_SESSION_TOKEN) ?: ""
        val preferH264 = intent.getBooleanExtra(EXTRA_PREFER_H264, true)

        if (resultCode != Activity.RESULT_OK || dataIntent == null || sessionToken.isBlank()) {
            stopSelf()
            return START_NOT_STICKY
        }

        aesKey = CryptoHelper.deriveKey(roomCode, sessionToken)
        if (aesKey == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        ensureNotificationChannel()
        val notification = buildPersistentNotification(roomCode)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        instance = this
        startCaptureAndStream(resultCode, dataIntent, serverWsUrl, roomCode, sessionToken, preferH264)
        return START_NOT_STICKY
    }

    private fun ensureNotificationChannel() {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val ch = NotificationChannel(
            CHANNEL_ID,
            "LocalDesk Active Screen Sharing",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Stays visible whenever you share your screen or data to another device."
            setShowBadge(false)
        }
        mgr.createNotificationChannel(ch)
    }

    private fun buildPersistentNotification(roomCode: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, ScreenShareService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setContentTitle("Sharing Screen & Alerts to LocalDesk")
            .setContentText("E2EE Session $roomCode is active.")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openIntent)
            .addAction(android.R.drawable.ic_media_pause, "Stop Sharing", stopIntent)
            .build()
    }

    private fun startCaptureAndStream(
        resultCode: Int,
        data: Intent,
        serverWsUrl: String,
        roomCode: String,
        sessionToken: String,
        preferH264: Boolean
    ) {
        isSharing = true
        usingJpegFallback = false
        reconnectAttempt = 0
        wsReconnectHandler = Handler(mainLooper)
        val projectionMgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val projection = projectionMgr.getMediaProjection(resultCode, data)
        if (projection == null) {
            stopAllAndFinish()
            return
        }
        mediaProjection = projection
        projection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                stopAllAndFinish()
            }
        }, Handler(mainLooper))

        val metrics = DisplayMetrics()
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(metrics)
        val rawW = metrics.widthPixels.coerceAtLeast(720)
        val rawH = metrics.heightPixels.coerceAtLeast(1280)
        // MediaCodec requires dimensions aligned to multiples of 16
        val targetW = 720
        val targetH = (((rawH.toFloat() / rawW.toFloat()) * targetW).toInt().coerceAtLeast(480) / 16) * 16
        val density = metrics.densityDpi

        currentW = targetW
        currentH = targetH
        currentDensity = density
        currentRawW = rawW
        currentRawH = rawH
        activeServerUrl = serverWsUrl
        activeRoomCode = roomCode
        activeSessionToken = sessionToken

        connectWebSocket(serverWsUrl, roomCode, sessionToken, rawW, rawH)

        if (preferH264 && tryStartHardwareH264(projection, targetW, targetH, density)) {
            return
        }
        usingJpegFallback = true
        startJpegFallback(projection, targetW, targetH, density)
    }

    @Synchronized
    private fun switchToJpegFallback() {
        if (!isSharing || usingJpegFallback) return
        val projection = mediaProjection ?: return
        usingJpegFallback = true
        try { virtualDisplay?.release() } catch (_: Throwable) {}
        virtualDisplay = null
        try { mediaCodec?.stop(); mediaCodec?.release() } catch (_: Throwable) {}
        mediaCodec = null
        try { inputSurface?.release() } catch (_: Throwable) {}
        inputSurface = null
        encoderThread = null
        startJpegFallback(projection, currentW, currentH, currentDensity)
    }

    private fun tryStartHardwareH264(
        projection: MediaProjection,
        targetW: Int,
        targetH: Int,
        density: Int
    ): Boolean {
        return try {
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, targetW, targetH).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, 2_500_000)
                setInteger(MediaFormat.KEY_FRAME_RATE, 30)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            }
            val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            val surface = codec.createInputSurface()
            codec.start()

            mediaCodec = codec
            inputSurface = surface

            virtualDisplay = projection.createVirtualDisplay(
                "LocalDeskH264",
                targetW,
                targetH,
                density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                surface,
                null,
                null
            )

            encoderThread = Thread {
                val info = MediaCodec.BufferInfo()
                while (isSharing && !usingJpegFallback) {
                    val idx = try {
                        codec.dequeueOutputBuffer(info, 15_000L)
                    } catch (_: Throwable) {
                        break
                    }
                    if (idx >= 0) {
                        try {
                            val buf = codec.getOutputBuffer(idx)
                            if (buf != null && info.size > 0) {
                                val raw = ByteArray(info.size)
                                buf.position(info.offset)
                                buf.limit(info.offset + info.size)
                                buf.get(raw)
                                sendEncryptedBytes(CryptoHelper.TYPE_H264, raw)
                            }
                        } finally {
                            codec.releaseOutputBuffer(idx, false)
                        }
                    }
                }
            }.apply {
                name = "LocalDeskH264Out"
                start()
            }
            true
        } catch (_: Throwable) {
            try { mediaCodec?.release() } catch (_: Throwable) {}
            try { inputSurface?.release() } catch (_: Throwable) {}
            mediaCodec = null
            inputSurface = null
            false
        }
    }

    private fun startJpegFallback(
        projection: MediaProjection,
        targetW: Int,
        targetH: Int,
        density: Int
    ) {
        captureThread = HandlerThread("LocalDeskCapture").apply { start() }
        captureHandler = Handler(captureThread!!.looper)

        imageReader = ImageReader.newInstance(targetW, targetH, PixelFormat.RGBA_8888, 2).apply {
            setOnImageAvailableListener({ reader ->
                val image = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                try {
                    val now = System.currentTimeMillis()
                    if (now - lastFrameMs < 40L || webSocket == null) {
                        return@setOnImageAvailableListener
                    }
                    lastFrameMs = now
                    val plane = image.planes[0]
                    val buffer = plane.buffer
                    val pixelStride = plane.pixelStride
                    val rowStride = plane.rowStride
                    val rowPadding = rowStride - pixelStride * targetW
                    val bmp = Bitmap.createBitmap(
                        targetW + rowPadding / pixelStride,
                        targetH,
                        Bitmap.Config.ARGB_8888
                    )
                    bmp.copyPixelsFromBuffer(buffer)
                    val cropped = Bitmap.createBitmap(bmp, 0, 0, targetW, targetH)
                    if (cropped !== bmp) bmp.recycle()
                    val out = ByteArrayOutputStream()
                    cropped.compress(Bitmap.CompressFormat.JPEG, 70, out)
                    cropped.recycle()
                    sendEncryptedBytes(CryptoHelper.TYPE_JPEG, out.toByteArray())
                } catch (_: Throwable) {
                    // Skip dropped frame cleanly
                } finally {
                    image.close()
                }
            }, captureHandler)
        }

        virtualDisplay = projection.createVirtualDisplay(
            "LocalDeskMirror",
            targetW,
            targetH,
            density,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader!!.surface,
            null,
            captureHandler
        )
    }

    fun sendEncryptedJson(obj: JSONObject) {
        sendEncryptedBytes(CryptoHelper.TYPE_JSON, obj.toString().toByteArray(Charsets.UTF_8))
    }

    private fun sendEncryptedBytes(typeByte: Byte, payload: ByteArray) {
        val key = aesKey ?: return
        val ws = webSocket ?: return
        val encrypted = CryptoHelper.encrypt(key, typeByte, payload)
        ws.send(encrypted.toByteString())
    }

    private fun scheduleWebSocketReconnect() {
        if (!isSharing) return
        val handler = wsReconnectHandler ?: return
        val delayMs = (600L * (1 shl reconnectAttempt.coerceAtMost(3))).coerceAtMost(4000L)
        reconnectAttempt += 1
        handler.postDelayed({
            if (isSharing && webSocket == null && activeServerUrl.isNotBlank()) {
                connectWebSocket(activeServerUrl, activeRoomCode, activeSessionToken, currentRawW, currentRawH)
            }
        }, delayMs)
    }

    private fun connectWebSocket(
        baseUrl: String,
        roomCode: String,
        sessionToken: String,
        rawW: Int,
        rawH: Int
    ) {
        val cleanBase = baseUrl.trim().trimEnd('/')
        val wsBase = when {
            cleanBase.startsWith("ws://") || cleanBase.startsWith("wss://") -> cleanBase
            cleanBase.startsWith("https://") -> "wss://${cleanBase.removePrefix("https://")}"
            cleanBase.startsWith("http://") -> "ws://${cleanBase.removePrefix("http://")}"
            else -> "ws://$cleanBase"
        }
        val model = URLEncoder.encode(Build.MODEL ?: "Android", "UTF-8")
        val codeEnc = URLEncoder.encode(roomCode, "UTF-8")
        val authHash = CryptoHelper.tokenAuthHash(roomCode, sessionToken)
        val target = "$wsBase/ws-adb?role=android&code=$codeEnc&auth=$authHash&model=$model&w=$rawW&h=$rawH"

        val req = Request.Builder().url(target).build()
        webSocket = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(ws: WebSocket, response: Response) {
                reconnectAttempt = 0
            }

            override fun onMessage(ws: WebSocket, bytes: ByteString) {
                val key = aesKey ?: return
                val decrypted = CryptoHelper.decrypt(key, bytes.toByteArray()) ?: return
                if (decrypted.first == CryptoHelper.TYPE_JSON) {
                    handleControlMessage(String(decrypted.second, Charsets.UTF_8))
                }
            }

            override fun onMessage(ws: WebSocket, text: String) {
                // Reject unencrypted JSON control commands when session key is active
            }

            override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                if (webSocket === ws) webSocket = null
                if (isSharing && code != 1000) {
                    scheduleWebSocketReconnect()
                }
            }

            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                if (webSocket === ws) webSocket = null
                scheduleWebSocketReconnect()
            }
        })
    }

    private fun handleControlMessage(raw: String) {
        try {
            val msg = JSONObject(raw)
            val msgType = msg.optString("type")
            if (msgType == "stream_mode") {
                if (msg.optString("mode") == "jpeg") {
                    Handler(mainLooper).post { switchToJpegFallback() }
                }
                return
            }
            val touch = RemoteTouchService.instance ?: return
            when (msgType) {
                "tap" -> touch.performTapPx(
                    msg.optDouble("x", 0.0).toFloat(),
                    msg.optDouble("y", 0.0).toFloat()
                )
                "swipe" -> touch.performSwipePx(
                    msg.optDouble("x1", 0.0).toFloat(),
                    msg.optDouble("y1", 0.0).toFloat(),
                    msg.optDouble("x2", 0.0).toFloat(),
                    msg.optDouble("y2", 0.0).toFloat(),
                    msg.optLong("duration", 180L)
                )
                "key" -> touch.performKeycode(msg.optString("keycode", ""))
            }
        } catch (_: Throwable) {
            // Ignore malformed control payload
        }
    }

    private fun stopAllAndFinish() {
        isSharing = false
        usingJpegFallback = false
        wsReconnectHandler?.removeCallbacksAndMessages(null)
        wsReconnectHandler = null
        if (instance === this) instance = null
        try { webSocket?.close(1000, "Stopped by user") } catch (_: Throwable) {}
        webSocket = null
        try { virtualDisplay?.release() } catch (_: Throwable) {}
        virtualDisplay = null
        try { mediaCodec?.stop(); mediaCodec?.release() } catch (_: Throwable) {}
        mediaCodec = null
        try { inputSurface?.release() } catch (_: Throwable) {}
        inputSurface = null
        try { imageReader?.close() } catch (_: Throwable) {}
        imageReader = null
        try { mediaProjection?.stop() } catch (_: Throwable) {}
        mediaProjection = null
        captureThread?.quitSafely()
        captureThread = null
        encoderThread = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        isSharing = false
        if (instance === this) instance = null
        super.onDestroy()
    }

    companion object {
        const val CHANNEL_ID = "localdesk_live_share"
        const val NOTIFICATION_ID = 4102
        const val ACTION_STOP = "com.localdesk.app.STOP_SHARE"
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_DATA_INTENT = "data_intent"
        const val EXTRA_SERVER_URL = "server_url"
        const val EXTRA_ROOM_CODE = "room_code"
        const val EXTRA_SESSION_TOKEN = "session_token"
        const val EXTRA_PREFER_H264 = "prefer_h264"

        @Volatile
        var isSharing: Boolean = false
            private set

        @Volatile
        var instance: ScreenShareService? = null
            private set
    }
}
