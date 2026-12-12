package com.localdesk.app

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Context
import android.graphics.Path
import android.os.Build
import android.util.DisplayMetrics
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent

/**
 * Performs OS-wide touch taps, drags, swipes, and global navigation keys
 * during an active LocalDesk MediaProjection session approved by the user.
 */
class RemoteTouchService : AccessibilityService() {

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Not needed; we only dispatch gestures explicitly triggered by the user's desktop.
    }

    override fun onInterrupt() {
        // Ignore service interruption cleanly
    }

    override fun onDestroy() {
        super.onDestroy()
        if (instance === this) {
            instance = null
        }
    }

    private fun screenDimensions(): Pair<Int, Int> {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = wm.currentWindowMetrics.bounds
            bounds.width().coerceAtLeast(1) to bounds.height().coerceAtLeast(1)
        } else {
            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(metrics)
            metrics.widthPixels.coerceAtLeast(1) to metrics.heightPixels.coerceAtLeast(1)
        }
    }

    fun performTapPx(x: Float, y: Float) {
        val (w, h) = screenDimensions()
        val cx = x.coerceIn(1f, (w - 1).toFloat())
        val cy = y.coerceIn(1f, (h - 1).toFloat())
        val path = Path().apply { moveTo(cx, cy) }
        val stroke = GestureDescription.StrokeDescription(path, 0L, 45L)
        dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
    }

    fun performSwipePx(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long) {
        val (w, h) = screenDimensions()
        val sx = x1.coerceIn(1f, (w - 1).toFloat())
        val sy = y1.coerceIn(1f, (h - 1).toFloat())
        val ex = x2.coerceIn(1f, (w - 1).toFloat())
        val ey = y2.coerceIn(1f, (h - 1).toFloat())
        val path = Path().apply {
            moveTo(sx, sy)
            lineTo(ex, ey)
        }
        val dur = durationMs.coerceIn(60L, 1500L)
        val stroke = GestureDescription.StrokeDescription(path, 0L, dur)
        dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
    }

    fun performKeycode(keycode: String) {
        when (keycode) {
            "KEYCODE_BACK" -> performGlobalAction(GLOBAL_ACTION_BACK)
            "KEYCODE_HOME" -> performGlobalAction(GLOBAL_ACTION_HOME)
            "KEYCODE_APP_SWITCH" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
            "KEYCODE_POWER" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
            }
        }
    }

    companion object {
        @Volatile
        var instance: RemoteTouchService? = null
            private set
    }
}
