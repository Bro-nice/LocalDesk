package com.localdesk.app

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject

/**
 * Forwards real Android notifications (SMS, WhatsApp, incoming calls, etc.)
 * encrypted over the active LocalDesk session when enabled by the user.
 */
class LocalDeskNotificationService : NotificationListenerService() {

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName == packageName) return
        val svc = ScreenShareService.instance ?: return
        if (!ScreenShareService.isSharing) return

        val extras = sbn.notification?.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        if (title.isEmpty() && text.isEmpty()) return

        val appLabel = try {
            val pm = applicationContext.packageManager
            val info = pm.getApplicationInfo(sbn.packageName, 0)
            pm.getApplicationLabel(info).toString()
        } catch (_: Throwable) {
            sbn.packageName
        }

        val payload = JSONObject().apply {
            put("type", "notification")
            put("id", sbn.key ?: "${sbn.packageName}:${sbn.postTime}")
            put("app", appLabel)
            put("sender", title.ifEmpty { appLabel })
            put("message", text.ifEmpty { title })
            put("timestamp", sbn.postTime)
        }
        svc.sendEncryptedJson(payload)
    }
}
