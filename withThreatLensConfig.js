const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withMainApplication, withDangerousMod, withAppBuildGradle } = require('@expo/config-plugins');

// Apps the Scanner settings can list. Android 11+ hides other apps unless they are
// declared in <queries>. Keep in sync with ALLOWED_MESSAGING_PACKAGES in
// src/utils/notificationFilters.ts.
const SUPPORTED_MESSAGING_PACKAGES = [
  'com.whatsapp', 'com.whatsapp.w4b', 'com.google.android.apps.messaging',
  'com.google.android.apps.googlevoice', 'com.android.mms', 'com.samsung.android.messaging',
  'com.sonyericsson.conversations', 'com.miui.smsextra', 'com.oneplus.mms',
  'com.oplus.message', 'com.coloros.message', 'com.vivo.messaging',
  'com.htc.sense.mms', 'com.huawei.message', 'org.telegram.messenger',
  'org.telegram.plus', 'org.thoughtcrime.securesms', 'com.facebook.orca',
  'com.instagram.android', 'com.discord', 'jp.naver.line.android',
  'com.tencent.mm', 'com.viber.voip', 'com.kakao.talk',
  'com.zing.zalo', 'com.skype.raider', 'com.microsoft.teams',
  'com.bbm', 'com.google.android.gm', 'com.microsoft.office.outlook',
  'com.yahoo.mobile.client.android.mail', 'ch.protonmail.android', 'com.samsung.android.email.provider',
  'com.sonyericsson.email', 'com.tencent.androidqqmail', 'com.my.mail',
  'com.readdle.spark',
];

function withThreatLensManifest(config) {
  return withAndroidManifest(config, async config => {
    const androidManifest = config.modResults;
    const mainApplication = androidManifest.manifest.application[0];

    // Add NotificationListenerService
    if (!mainApplication.service) {
      mainApplication.service = [];
    }

    const hasService = mainApplication.service.some(
      s => s.$['android:name'] === '.NotificationService'
    );

    if (!hasService) {
      mainApplication.service.push({
        $: {
          'android:name': '.NotificationService',
          'android:label': 'ThreatLens Breach Scanner',
          'android:permission': 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
          'android:exported': 'true'
        },
        'intent-filter': [
          {
            action: [{ $: { 'android:name': 'android.service.notification.NotificationListenerService' } }]
          }
        ]
      });
    }

    const hasHeadlessService = mainApplication.service.some(
      s => s.$['android:name'] === '.HeadlessNotificationTaskService'
    );
    if (!hasHeadlessService) {
      mainApplication.service.push({
        $: {
          'android:name': '.HeadlessNotificationTaskService',
          'android:exported': 'false',
        }
      });
    }

    if (!androidManifest.manifest.queries) {
      androidManifest.manifest.queries = [{}];
    }
    const queries = androidManifest.manifest.queries[0];
    queries.package = queries.package || [];
    const declared = new Set(queries.package.map(p => p.$['android:name']));
    for (const name of SUPPORTED_MESSAGING_PACKAGES) {
      if (!declared.has(name)) {
        queries.package.push({ $: { 'android:name': name } });
      }
    }

    // Add ACTION_SEND intent filter to MainActivity
    const mainActivity = mainApplication.activity.find(
      a => a.$['android:name'] === '.MainActivity'
    );

    if (mainActivity) {
      if (!mainActivity['intent-filter']) {
        mainActivity['intent-filter'] = [];
      }
      
      const hasActionSend = mainActivity['intent-filter'].some(
        f => f.action && f.action.some(a => a.$['android:name'] === 'android.intent.action.SEND')
      );

      if (!hasActionSend) {
        mainActivity['intent-filter'].push({
          action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
          category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
          data: [{ $: { 'android:mimeType': 'text/plain' } }]
        });
      }
    }

    return config;
  });
}

function withThreatLensMainApp(config) {
  return withMainApplication(config, async config => {
    const source = config.modResults.contents;
    if (source.includes('add(NotificationPackage())')) {
      return config;
    }

    if (source.includes('// add(MyReactNativePackage())')) {
      config.modResults.contents = source.replace(
        '// add(MyReactNativePackage())',
        '// add(MyReactNativePackage())\n              add(NotificationPackage())'
      );
      return config;
    }

    config.modResults.contents = source.replace(
      'PackageList(this).packages.apply {',
      'PackageList(this).packages.apply {\n              add(NotificationPackage())'
    );

    return config;
  });
}

function withThreatLensDependencies(config) {
  return withAppBuildGradle(config, (config) => {
    const dependency =
      'implementation "androidx.work:work-runtime-ktx:2.10.1"';

    if (!config.modResults.contents.includes("androidx.work:work-runtime-ktx")) {
      config.modResults.contents = config.modResults.contents.replace(
        /dependencies\s*\{/,
        `dependencies {
    ${dependency}`
      );
    }

    return config;
  });
}

function getAndroidPackage(config) {
  return config?.android?.package || 'com.anonymous.threatlens';
}

function writeFileIfChanged(filePath, content) {
  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath, 'utf8');
    if (existing === content) {
      return;
    }
  }
  fs.writeFileSync(filePath, content, 'utf8');
}

function headlessTaskServiceSource(packageName) {
  return `package ${packageName}

import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

class HeadlessNotificationTaskService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val extras = intent?.extras ?: return null
    return HeadlessJsTaskConfig(
      "ThreatLensNotificationTask",
      Arguments.fromBundle(extras),
      30_000L,
      true
    )
  }
}
`;
}

function notificationServiceSource(packageName) {
  return `package ${packageName}

import android.app.Notification
import android.content.Intent
import android.os.Bundle
import android.os.Parcelable
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.work.Data
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import org.json.JSONObject

class NotificationService : NotificationListenerService() {

  companion object {
    const val ACTION_NOTIFICATION_CAPTURED = "${packageName}.NOTIFICATION_CAPTURED"
    const val EXTRA_PACKAGE_NAME = "packageName"
    const val EXTRA_TITLE = "title"
    const val EXTRA_APP_NAME = "appName"
    const val EXTRA_TEXT = "text"
    const val EXTRA_IS_TRUNCATED = "isTruncated"
    const val EXTRA_POSTED_AT = "postedAt"
    const val EXTRA_CATEGORY = "category"
    const val EXTRA_IS_ONGOING = "isOngoing"
    private const val DEBUG_TAG = "ThreatLensNotif"
    private const val PREFS_NAME = "threatlens_prefs"
    private const val PREFS_SCANNER_SETTINGS = "scanner_settings"

    // Apps re-post old messages when a new one arrives, so remember them for a while.
    private const val DEDUP_WINDOW_MS = 6 * 60 * 60 * 1000L
    private const val MAX_FINGERPRINTS = 300
    private val recentFingerprints = mutableMapOf<String, Long>()
    private val STACKED_MESSAGING_PACKAGES = setOf(
      "com.whatsapp", "com.whatsapp.w4b", "com.google.android.apps.messaging",
      "com.google.android.apps.googlevoice", "com.android.mms", "com.samsung.android.messaging",
      "com.sonyericsson.conversations", "com.miui.smsextra", "com.oneplus.mms",
      "com.oplus.message", "com.coloros.message", "com.vivo.messaging", "com.htc.sense.mms",
      "com.huawei.message", "org.telegram.messenger", "org.telegram.plus",
      "org.thoughtcrime.securesms", "com.facebook.orca", "com.instagram.android",
      "com.discord", "jp.naver.line.android", "com.tencent.mm", "com.viber.voip",
      "com.kakao.talk", "com.zing.zalo", "com.skype.raider", "com.microsoft.teams", "com.bbm"
    )
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null) {
      return
    }

    if (sbn.packageName == packageName) {
      return
    }

    if (!isScanningAllowed(sbn.packageName)) {
      return
    }

    // Group summaries repeat the chat notification as "Sender: text", which would be scanned twice.
    if ((sbn.notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) {
      Log.d(DEBUG_TAG, "[DEBUG-notif] group summary skip pkg=\${sbn.packageName}")
      return
    }

    val extras = sbn.notification.extras ?: Bundle.EMPTY
    val messageText = extractBestText(sbn.packageName, extras)
    val title = extractBestTitle(extras)
    val isTruncated = isLikelyTruncated(messageText)
    val category = sbn.notification.category.orEmpty()
    val isOngoing = sbn.isOngoing
    Log.d(DEBUG_TAG, "[DEBUG-notif] posted pkg=\${sbn.packageName} title=\${title.take(40)} textLen=\${messageText.length}")

    val normalizedMessage = messageText.trim().lowercase()
    val fingerprint = if (normalizedMessage.isNotEmpty()) {
      "\${sbn.packageName}::\${normalizedMessage}"
    } else {
      "\${sbn.packageName}::\${sbn.key}::\${sbn.postTime}"
    }
    val now = System.currentTimeMillis()
    synchronized(recentFingerprints) {
      recentFingerprints.entries.removeAll { now - it.value > DEDUP_WINDOW_MS }
      if (recentFingerprints.containsKey(fingerprint)) {
        Log.d(DEBUG_TAG, "[DEBUG-notif] dedup skip pkg=\${sbn.packageName}")
        return
      }
      if (recentFingerprints.size >= MAX_FINGERPRINTS) {
        recentFingerprints.remove(recentFingerprints.keys.first())
      }
      recentFingerprints[fingerprint] = now
    }

    // Alerts name the app ("WhatsApp"), not the package.
    val appName = appLabel(sbn.packageName)

    // Path 1: broadcast to dynamic receiver (works when app is alive)
    val intent = Intent(ACTION_NOTIFICATION_CAPTURED).apply {
      \`package\` = packageName
      putExtra(EXTRA_PACKAGE_NAME, sbn.packageName)
      putExtra(EXTRA_APP_NAME, appName)
      putExtra(EXTRA_TITLE, title)
      putExtra(EXTRA_TEXT, messageText)
      putExtra(EXTRA_IS_TRUNCATED, isTruncated)
      putExtra(EXTRA_POSTED_AT, sbn.postTime)
      putExtra(EXTRA_CATEGORY, category)
      putExtra(EXTRA_IS_ONGOING, isOngoing)
    }
    sendBroadcast(intent)
    Log.d(DEBUG_TAG, "[DEBUG-notif] broadcast sent pkg=\${sbn.packageName}")

    // Path 2: WorkManager → HeadlessJS (works when app is backgrounded/killed)
    try {
      val inputData = Data.Builder()
        .putString(EXTRA_PACKAGE_NAME, sbn.packageName)
        .putString(EXTRA_APP_NAME, appName)
        .putString(EXTRA_TITLE, title)
        .putString(EXTRA_TEXT, messageText)
        .putBoolean(EXTRA_IS_TRUNCATED, isTruncated)
        .putLong(EXTRA_POSTED_AT, sbn.postTime)
        .putString(EXTRA_CATEGORY, category)
        .putBoolean(EXTRA_IS_ONGOING, isOngoing)
        .build()

      val request = OneTimeWorkRequestBuilder<NotificationWorker>()
        .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        .setInputData(inputData)
        .build()

      WorkManager.getInstance(applicationContext).enqueue(request)
      Log.d(DEBUG_TAG, "[DEBUG-notif] worker enqueued pkg=\${sbn.packageName}")
    } catch (_: Exception) {
      // Broadcast above handles it when app is alive
    }
  }

  override fun onCreate() {
    super.onCreate()
    Log.d(DEBUG_TAG, "[DEBUG-notif] listener service created")
  }

  override fun onListenerConnected() {
    super.onListenerConnected()
    Log.d(DEBUG_TAG, "[DEBUG-notif] listener connected")
  }

  override fun onListenerDisconnected() {
    super.onListenerDisconnected()
    Log.d(DEBUG_TAG, "[DEBUG-notif] listener disconnected")
  }

  private fun extractBestText(sourcePackage: String, extras: Bundle): String {
    val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
    val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim().orEmpty()
    val subText = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim().orEmpty()
    val textLines = extractTextLines(extras)
    val latestMessagingStyleText = extractLatestMessagingStyleText(extras)
    val latestTextLine = textLines.lastOrNull().orEmpty()

    if (isLikelyStackedMessagingPackage(sourcePackage)) {
      return listOf(latestMessagingStyleText, latestTextLine, text, bigText, subText)
        .firstOrNull { it.isNotEmpty() }
        .orEmpty()
    }

    val joinedLines = textLines.joinToString("\\n")
    val messagingStyleText = extractAllMessagingStyleText(extras)

    return listOf(messagingStyleText, bigText, joinedLines, text, subText)
      .filter { it.isNotEmpty() }
      .maxByOrNull { it.length }
      .orEmpty()
  }

  private fun appLabel(pkg: String): String = try {
    packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
  } catch (_: Exception) {
    pkg
  }

  private fun extractBestTitle(extras: Bundle): String {
    val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
    val conversationTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)
      ?.toString()
      ?.trim()
      .orEmpty()

    return listOf(conversationTitle, title)
      .firstOrNull { it.isNotEmpty() }
      .orEmpty()
  }

  private fun extractTextLines(extras: Bundle): List<String> {
    return extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
      ?.mapNotNull { it?.toString()?.trim() }
      ?.filter { it.isNotEmpty() }
      .orEmpty()
  }

  private fun extractLatestMessagingStyleText(extras: Bundle): String {
    return try {
      val rawMessages = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
        extras.getParcelableArray(Notification.EXTRA_MESSAGES, Parcelable::class.java)
      } else {
        @Suppress("DEPRECATION")
        extras.getParcelableArray(Notification.EXTRA_MESSAGES)
      }

      val messages = Notification.MessagingStyle.Message.getMessagesFromBundleArray(rawMessages)
      messages
        .lastOrNull { !it.text?.toString()?.trim().isNullOrEmpty() }
        ?.text
        ?.toString()
        ?.trim()
        .orEmpty()
    } catch (_: Exception) {
      ""
    }
  }

  private fun extractAllMessagingStyleText(extras: Bundle): String {
    return try {
      val rawMessages = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
        extras.getParcelableArray(Notification.EXTRA_MESSAGES, Parcelable::class.java)
      } else {
        @Suppress("DEPRECATION")
        extras.getParcelableArray(Notification.EXTRA_MESSAGES)
      }

      val messages = Notification.MessagingStyle.Message.getMessagesFromBundleArray(rawMessages)
      messages
        .mapNotNull { it.text?.toString()?.trim() }
        .filter { it.isNotEmpty() }
        .joinToString("\\n")
    } catch (_: Exception) {
      ""
    }
  }

  private fun isLikelyStackedMessagingPackage(sourcePackage: String): Boolean {
    return STACKED_MESSAGING_PACKAGES.contains(sourcePackage) ||
      sourcePackage.contains(".mms") ||
      sourcePackage.endsWith(".sms")
  }

  // Scanner switches from the app's settings. Missing or unreadable settings mean everything is on.
  private fun isScanningAllowed(sourcePackage: String): Boolean {
    val raw = getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getString(PREFS_SCANNER_SETTINGS, null) ?: return true
    return try {
      val settings = JSONObject(raw)
      if (!settings.optBoolean("interceptionEnabled", true)) {
        Log.d(DEBUG_TAG, "[DEBUG-notif] scanning off skip pkg=\${sourcePackage}")
        return false
      }
      val disabledApps = settings.optJSONArray("disabledApps")
      val isAppOff = disabledApps != null && (0 until disabledApps.length()).any { disabledApps.optString(it) == sourcePackage }
      if (isAppOff) {
        Log.d(DEBUG_TAG, "[DEBUG-notif] app off skip pkg=\${sourcePackage}")
      }
      !isAppOff
    } catch (_: Exception) {
      true
    }
  }

  // Long messages usually arrive in full (MessagingStyle or big text), so only
  // treat the text as cut off when the app itself ended it with an ellipsis.
  private fun isLikelyTruncated(extractedText: String): Boolean {
    return extractedText.endsWith("...") || extractedText.endsWith("…")
  }
}
`;
}

function notificationModuleSource(packageName) {
  return `package ${packageName}

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.modules.core.DeviceEventManagerModule
import androidx.work.WorkManager
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

class NotificationModule(
  private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

  private val CHANNEL_ID = "threat-alerts"
  private val PREFS_NAME = "threatlens_prefs"
  private val PENDING_SCANS_FILE = "pending_scans.json"
  private var receiverRegistered = false
  private var lastSharedText: String? = null

  private val activityEventListener = object : BaseActivityEventListener() {
    override fun onNewIntent(intent: Intent) {
      emitSharedTextIfPresent(intent)
    }
  }

  private val notificationReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent == null || intent.action != NotificationService.ACTION_NOTIFICATION_CAPTURED) {
        return
      }

      val payload = Arguments.createMap().apply {
        putString(
          NotificationService.EXTRA_PACKAGE_NAME,
          intent.getStringExtra(NotificationService.EXTRA_PACKAGE_NAME).orEmpty()
        )
        putString(
          NotificationService.EXTRA_APP_NAME,
          intent.getStringExtra(NotificationService.EXTRA_APP_NAME).orEmpty()
        )
        putString(
          NotificationService.EXTRA_TITLE,
          intent.getStringExtra(NotificationService.EXTRA_TITLE).orEmpty()
        )
        putString(
          NotificationService.EXTRA_TEXT,
          intent.getStringExtra(NotificationService.EXTRA_TEXT).orEmpty()
        )
        putBoolean(
          NotificationService.EXTRA_IS_TRUNCATED,
          intent.getBooleanExtra(NotificationService.EXTRA_IS_TRUNCATED, false)
        )
        putString(
          NotificationService.EXTRA_CATEGORY,
          intent.getStringExtra(NotificationService.EXTRA_CATEGORY).orEmpty()
        )
        putBoolean(
          NotificationService.EXTRA_IS_ONGOING,
          intent.getBooleanExtra(NotificationService.EXTRA_IS_ONGOING, false)
        )
        putDouble(
          NotificationService.EXTRA_POSTED_AT,
          intent.getLongExtra(NotificationService.EXTRA_POSTED_AT, 0L).toDouble()
        )
      }

      emitEvent("NotificationReceived", payload)
    }
  }

  override fun getName(): String = "NotificationModule"

  override fun initialize() {
    super.initialize()
    reactContext.addActivityEventListener(activityEventListener)
    registerReceiverIfNeeded()
    emitSharedTextIfPresent(reactContext.currentActivity?.intent)
  }

  override fun invalidate() {
    reactContext.removeActivityEventListener(activityEventListener)
    unregisterReceiverIfNeeded()
    super.invalidate()
  }

  @ReactMethod
  fun storeNimKey(apiKey: String) {
    reactContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString("nim_api_key", apiKey)
      .apply()
  }

  @ReactMethod
  fun setAppActive(isActive: Boolean) {
    reactContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putBoolean("app_active", isActive)
      .apply()
  }

  // Scanner switches as JSON, read by the listener and the killed-app worker.
  @ReactMethod
  fun setScannerSettings(json: String) {
    reactContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString("scanner_settings", json)
      .apply()
  }

  @ReactMethod
  fun getInstalledApps(packages: ReadableArray, promise: Promise) {
    val pm = reactContext.packageManager
    val result = Arguments.createArray()
    for (i in 0 until packages.size()) {
      val name = packages.getString(i) ?: continue
      try {
        val info = pm.getApplicationInfo(name, 0)
        result.pushMap(Arguments.createMap().apply {
          putString("packageName", name)
          putString("label", pm.getApplicationLabel(info).toString())
        })
      } catch (_: Exception) {
        // Not installed (or not visible); leave it out.
      }
    }
    promise.resolve(result)
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required by NativeEventEmitter on newer React Native versions.
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required by NativeEventEmitter on newer React Native versions.
  }

  @ReactMethod
  fun openNotificationAccessSettings() {
    val intent = Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS").apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    reactContext.startActivity(intent)
  }

  @ReactMethod
  fun showNotification(title: String, body: String, deepLink: String) {
    ensureChannel()
    val builder = NotificationCompat.Builder(reactContext, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_threatlens)
      .setColor(0xFF83D0AE.toInt())
      .setContentTitle(title)
      .setContentText(body)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setAutoCancel(true)
    if (deepLink.isNotEmpty()) {
      val tapIntent = Intent(Intent.ACTION_VIEW, Uri.parse(deepLink)).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        setPackage(reactContext.packageName)
      }
      val pendingIntent = PendingIntent.getActivity(
        reactContext, deepLink.hashCode(), tapIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      builder.setContentIntent(pendingIntent)
    }
    NotificationManagerCompat.from(reactContext)
      .notify(System.currentTimeMillis().toInt(), builder.build())
  }

  @ReactMethod
  fun consumePendingScans(promise: Promise) {
    try {
      val file = File(reactContext.filesDir, PENDING_SCANS_FILE)
      if (!file.exists()) {
        promise.resolve("[]")
        return
      }

      val raw = file.readText()
      file.delete()
      promise.resolve(raw)
    } catch (error: Exception) {
      promise.reject("PENDING_SCANS_READ_FAILED", error)
    }
  }

  // Image upload queue (src/services/imageUploadQueue.ts). The payload waits in a private
  // file and ImageUploadWorker sends it once the phone is online.
  @ReactMethod
  fun queueImageUpload(url: String, authorization: String, body: String, watermarkId: String, promise: Promise) {
    try {
      File(reactContext.filesDir, ImageUploadWorker.PENDING_FILE).writeText(
        JSONObject()
          .put("url", url)
          .put("authorization", authorization)
          .put("body", body)
          .put("watermarkId", watermarkId)
          .put("queuedAt", System.currentTimeMillis())
          .toString()
      )
      File(reactContext.filesDir, ImageUploadWorker.RESULT_FILE).delete()
      ImageUploadWorker.enqueue(reactContext, true)
      promise.resolve(true)
    } catch (error: Exception) {
      promise.reject("UPLOAD_QUEUE_FAILED", error)
    }
  }

  @ReactMethod
  fun getImageUploadState(promise: Promise) {
    val state = JSONObject()
    val pending = File(reactContext.filesDir, ImageUploadWorker.PENDING_FILE)
    if (pending.exists()) {
      val watermarkId = try { JSONObject(pending.readText()).optString("watermarkId") } catch (_: Exception) { "" }
      state.put("pending", JSONObject().put("watermarkId", watermarkId))
    }
    val result = File(reactContext.filesDir, ImageUploadWorker.RESULT_FILE)
    if (result.exists()) {
      val parsed = try {
        JSONObject(result.readText())
      } catch (_: Exception) {
        JSONObject().put("state", "failed").put("watermarkId", "").put("reason", "lost").put("at", 0)
      }
      state.put("result", parsed)
    }
    promise.resolve(state.toString())
  }

  // resetDelay true: "Try now". false: just make sure a waiting payload has a job.
  @ReactMethod
  fun retryImageUpload(resetDelay: Boolean) {
    if (File(reactContext.filesDir, ImageUploadWorker.PENDING_FILE).exists()) {
      ImageUploadWorker.enqueue(reactContext, resetDelay)
    }
  }

  // Cancels the job and drops the payload. recordStopped leaves a "stopped" result for the Shield card.
  @ReactMethod
  fun stopImageUpload(recordStopped: Boolean, promise: Promise) {
    WorkManager.getInstance(reactContext).cancelUniqueWork(ImageUploadWorker.WORK_NAME)
    val pending = File(reactContext.filesDir, ImageUploadWorker.PENDING_FILE)
    val watermarkId = try { JSONObject(pending.readText()).optString("watermarkId") } catch (_: Exception) { "" }
    val hadPending = pending.exists()
    pending.delete()
    if (recordStopped && hadPending) {
      ImageUploadWorker.writeResult(reactContext, "stopped", watermarkId, "stopped")
    }
    promise.resolve(true)
  }

  @ReactMethod
  fun clearImageUploadResult() {
    File(reactContext.filesDir, ImageUploadWorker.RESULT_FILE).delete()
  }

  @ReactMethod
  fun appendPendingScan(scanJson: String, promise: Promise) {
    try {
      appendPendingScanRecord(JSONObject(scanJson))
      promise.resolve(true)
    } catch (error: Exception) {
      promise.reject("PENDING_SCAN_APPEND_FAILED", error)
    }
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(CHANNEL_ID, "Scam alerts", NotificationManager.IMPORTANCE_HIGH).apply {
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 250, 250, 250)
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
    }
    manager.createNotificationChannel(channel)
  }

  @ReactMethod
  fun isNotificationAccessGranted(promise: Promise) {
    try {
      val enabledListeners = Settings.Secure.getString(
        reactContext.contentResolver,
        "enabled_notification_listeners"
      ).orEmpty()

      val granted = enabledListeners.contains(reactContext.packageName)
      promise.resolve(granted)
    } catch (error: Exception) {
      promise.reject("NOTIFICATION_ACCESS_CHECK_FAILED", error)
    }
  }

  @ReactMethod
  fun getInitialSharedText(promise: Promise) {
    try {
      val text = consumeSharedText(reactContext.currentActivity?.intent)
      promise.resolve(text)
    } catch (error: Exception) {
      promise.reject("SHARE_INTENT_READ_FAILED", error)
    }
  }

  private fun registerReceiverIfNeeded() {
    if (receiverRegistered) {
      return
    }

    val filter = IntentFilter(NotificationService.ACTION_NOTIFICATION_CAPTURED)
    ContextCompat.registerReceiver(
      reactContext,
      notificationReceiver,
      filter,
      ContextCompat.RECEIVER_NOT_EXPORTED
    )
    receiverRegistered = true
  }

  private fun unregisterReceiverIfNeeded() {
    if (!receiverRegistered) {
      return
    }

    try {
      reactContext.unregisterReceiver(notificationReceiver)
    } catch (_: IllegalArgumentException) {
      // Receiver may already be unregistered when React context is recreated.
    } finally {
      receiverRegistered = false
    }
  }

  private fun emitEvent(eventName: String, params: com.facebook.react.bridge.WritableMap) {
    if (!reactContext.hasActiveReactInstance()) {
      return
    }

    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(eventName, params)
  }

  private fun emitSharedTextIfPresent(intent: Intent?) {
    val text = consumeSharedText(intent) ?: return

    val payload = Arguments.createMap().apply {
      putString("text", text)
    }
    emitEvent("SharedTextReceived", payload)
  }

  private fun consumeSharedText(intent: Intent?): String? {
    if (intent?.action != Intent.ACTION_SEND) {
      return null
    }

    val type = intent.type.orEmpty()
    if (!type.startsWith("text/")) {
      return null
    }

    val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
    if (sharedText.isBlank()) {
      return null
    }

    if (sharedText == lastSharedText) {
      return null
    }

    lastSharedText = sharedText
    return sharedText
  }

  private fun appendPendingScanRecord(result: JSONObject) {
    val file = File(reactContext.filesDir, PENDING_SCANS_FILE)
    val existing = if (file.exists()) {
      try {
        JSONArray(file.readText())
      } catch (_: Exception) {
        JSONArray()
      }
    } else {
      JSONArray()
    }

    val updated = JSONArray()
    updated.put(result)
    for (index in 0 until existing.length()) {
      updated.put(existing.get(index))
    }
    file.writeText(updated.toString())
  }
}
`;
}

function notificationPackageSource(packageName) {
  return `package ${packageName}

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class NotificationPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(NotificationModule(reactContext))
  }

  override fun createViewManagers(
    reactContext: ReactApplicationContext
  ): List<ViewManager<*, *>> {
    return emptyList()
  }
}
`;
}

function notificationWorkerSource(packageName) {
  return `package ${packageName}

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.facebook.react.HeadlessJsTaskService
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

class NotificationWorker(context: Context, params: WorkerParameters) : Worker(context, params) {

  companion object {
    private const val CHANNEL_ID = "threat-alerts"
    private const val PREFS_NAME = "threatlens_prefs"
    private const val PREFS_NIM_KEY = "nim_api_key"
    private const val PREFS_APP_ACTIVE = "app_active"
    private const val PREFS_SCANNER_SETTINGS = "scanner_settings"
    private const val PENDING_SCANS_FILE = "pending_scans.json"
    private const val NIM_BASE_URL = "https://integrate.api.nvidia.com/v1/chat/completions"
    private const val DEBUG_TAG = "ThreatLensNotif"
    private const val WORKER_DEDUP_WINDOW_MS = 120_000L
    // Reasoning models: requests turn thinking off so the answer isn't empty.
    private val NIM_MODELS = listOf(
      "nvidia/nemotron-3.5-lightning-30b-a3b",
      "nvidia/nemotron-3.5-super-vl-120b-a12b"
    )
    private val recentWorkerFingerprints = mutableMapOf<String, Long>()
    private val LOW_SIGNAL_PATTERNS = listOf(
      Regex("""(?i)\\bis typing\\b"""),
      Regex("""(?i)\\breacted to your (message|story)\\b"""),
      Regex("""(?i)\\bmentioned you in a (story|post)\\b"""),
      Regex("""(?i)\\bstarted a call\\b"""),
      Regex("""(?i)\\bmissed (voice|video) call\\b"""),
      Regex("""(?i)\\bmissed call\\b"""),
      Regex("""(?i)^new message$""")
    )
    private val NOISE_PATTERNS = listOf(
      Regex("""(?i)shared mobile data"""), Regex("""(?i)device connected"""),
      Regex("""(?i)checking for new messages"""), Regex("""(?i)checking for updates"""),
      Regex("""(?i)update available"""), Regex("""(?i)app updates? available"""),
      Regex("""(?i)\\b\\d+\\s+apps?\\s+(updated|installed|ready to update)\\b"""),
      Regex("""(?i)\\b(downloading|installing)\\s+(update|updates|app|apps)\\b"""),
      Regex("""(?i)\\b(update|installation)\\s+(complete|completed|successful)\\b"""),
      Regex("""(?i)\\b(app|apps)\\s+(installed|uninstalled)\\b"""),
      Regex("""(?i)is doing work in the background"""), Regex("""(?i)working in the background"""),
      Regex("""(?i)sync in progress"""), Regex("""(?i)syncing"""),
      Regex("""(?i)backup in progress"""), Regex("""(?i)usb debugging"""),
      Regex("""(?i)charging this device via usb"""), Regex("""(?i)ongoing call"""),
      Regex("""(?i)wi[- ]?fi hotspot on"""), Regex("""(?i)not connected to any device"""),
      Regex("""(?i)tap to view more options"""), Regex("""(?i)^android system$""")
    )
    private val MESSAGING_PACKAGES_WITH_SHORT_FILTER = setOf(
      "com.whatsapp","com.whatsapp.w4b","com.google.android.apps.messaging",
      "com.google.android.apps.googlevoice","com.android.mms","com.samsung.android.messaging",
      "com.sonyericsson.conversations","com.miui.smsextra","com.oneplus.mms",
      "com.oplus.message","com.coloros.message","com.vivo.messaging","com.htc.sense.mms",
      "com.huawei.message","org.telegram.messenger","org.telegram.plus",
      "org.thoughtcrime.securesms","com.facebook.orca","com.instagram.android",
      "com.discord","jp.naver.line.android","com.tencent.mm","com.viber.voip",
      "com.kakao.talk","com.zing.zalo","com.skype.raider","com.microsoft.teams","com.bbm"
    )
    private val ALLOWED_MESSAGING_PACKAGES = setOf(
      "com.whatsapp","com.whatsapp.w4b","com.google.android.apps.messaging",
      "com.google.android.apps.googlevoice","com.android.mms","com.samsung.android.messaging",
      "com.sonyericsson.conversations","com.miui.smsextra","com.oneplus.mms",
      "com.oplus.message","com.coloros.message","com.vivo.messaging","com.htc.sense.mms",
      "com.huawei.message","org.telegram.messenger","org.telegram.plus",
      "org.thoughtcrime.securesms","com.facebook.orca","com.instagram.android",
      "com.discord","jp.naver.line.android","com.tencent.mm","com.viber.voip",
      "com.kakao.talk","com.zing.zalo","com.skype.raider","com.microsoft.teams","com.bbm",
      "com.google.android.gm","com.microsoft.office.outlook",
      "com.yahoo.mobile.client.android.mail","ch.protonmail.android",
      "com.samsung.android.email.provider","com.sonyericsson.email"
    )
    // Short messages that mention any of these are scanned anyway; lures are often brief.
    private val THREAT_KW = Regex("""(?i)kyc|otp|cvv|\\bpin\\b|password|lottery|prize|winner|verify|suspend|block|arrest|urgent|click|tap here|https?:|www\\.|link|video|photo|claim|reward|account|bank|new number|refund|upi|gift|\\bwon\\b|job|invest|loan""")
    // Media notifications with no caption carry nothing to scan.
    private val MEDIA_ONLY = Regex("""(?i)^\\W*(?:sent an? )?(?:sticker|photo|video|gif|audio|voice message|document|contact|location|live location)\\b[\\s\\d:().]*$""")
    private val SYSTEM_PROMPT = """
You are a cybersecurity expert for the Indian market. Classify messages as exactly one of SAFE, PROMO, SCAM, or PHISHING. Most messages are harmless.
PHISHING: asks to share/enter OTP, PIN, CVV, password or card details, or links to verify/reactivate/update KYC.
SCAM: impersonation with threats (police, electricity, courier), personal mobile numbers, fake prizes, jobs, investments, refund-by-mistake requests.
PROMO: marketing, offers, sales, recharge plans, even from unknown senders.
SAFE: everything else, incl. bank/UPI transaction alerts, OTPs sent to the user (a "do not share" warning means genuine), deliveries, bills, personal chat.
RULES: An unknown or short-code sender is not a threat by itself. Financial keywords alone do NOT make a message suspicious. SAFE/PROMO: red_flags and suggested_actions=[]. confidence 0-100.
STYLE: write for someone who isn't technical. explanation is 1-2 short sentences in everyday words. red_flags are a few words each ("Asks for your OTP"). suggested_actions are short commands ("Block this number"). No jargon, no dashes.
Respond ONLY with valid JSON: {"classification":"SAFE|PROMO|SCAM|PHISHING","confidence":0-100,"explanation":"1-2 short sentences","red_flags":[],"suggested_actions":[]}
    """.trimIndent()
  }

  override fun doWork(): Result {
    val pkg = inputData.getString(NotificationService.EXTRA_PACKAGE_NAME) ?: return Result.success()
    val title = inputData.getString(NotificationService.EXTRA_TITLE).orEmpty()
    val appName = inputData.getString(NotificationService.EXTRA_APP_NAME).orEmpty().ifBlank { pkg }
    val text = inputData.getString(NotificationService.EXTRA_TEXT).orEmpty()
    val isTruncated = inputData.getBoolean(NotificationService.EXTRA_IS_TRUNCATED, false)
    val category = inputData.getString(NotificationService.EXTRA_CATEGORY).orEmpty()
    val isOngoing = inputData.getBoolean(NotificationService.EXTRA_IS_ONGOING, false)
    Log.d(DEBUG_TAG, "[DEBUG-notif] worker start pkg=\${pkg} textLen=\${text.length} truncated=\${isTruncated}")
    if (!isAllowedPackage(pkg)) {
      return Result.success()
    }

    when (getAppProcessState()) {
      AppProcessState.ACTIVE -> {
        Log.d(DEBUG_TAG, "[DEBUG-notif] worker skip active app pkg=\${pkg}")
        return Result.success()
      }
      AppProcessState.ALIVE_IN_BACKGROUND -> {
        if (tryStartHeadlessTask(pkg, appName, title, text, isTruncated, category, isOngoing)) {
          Log.d(DEBUG_TAG, "[DEBUG-notif] worker delegated to headless js pkg=\${pkg}")
          return Result.success()
        }
        Log.d(DEBUG_TAG, "[DEBUG-notif] headless start failed, falling back native pkg=\${pkg}")
      }
      AppProcessState.NOT_RUNNING -> {
        Log.d(DEBUG_TAG, "[DEBUG-notif] worker native fallback process dead pkg=\${pkg}")
      }
    }

    return runNativeFallback(pkg, appName, title, text, isTruncated)
  }

  private enum class AppProcessState {
    ACTIVE,
    ALIVE_IN_BACKGROUND,
    NOT_RUNNING
  }

  private fun runNativeFallback(
    pkg: String,
    appName: String,
    title: String,
    text: String,
    isTruncated: Boolean
  ): Result {
    val nimKey = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getString(PREFS_NIM_KEY, null)
    if (nimKey.isNullOrBlank()) {
      Log.d(DEBUG_TAG, "[DEBUG-notif] worker skip missing key pkg=\${pkg}")
      return Result.success()
    }

    if (text.isBlank() || isNoise(title, text) || isLowSignal(pkg, title, text)) {
      Log.d(DEBUG_TAG, "[DEBUG-notif] worker skip filtered pkg=\${pkg} text=\${text.take(60)}")
      return Result.success()
    }

    if (isWorkerDuplicate(pkg, text)) {
      Log.d(DEBUG_TAG, "[DEBUG-notif] worker dedup skip pkg=\${pkg}")
      return Result.success()
    }

    val result = classifyWithNim(text, nimKey)

    // A cut-off preview is only trusted when it already looks like a threat;
    // otherwise ask the user for the full text.
    if (isTruncated && result?.classification != "SCAM" && result?.classification != "PHISHING") {
      if (!scannerSetting("pastePrompts")) {
        Log.d(DEBUG_TAG, "[DEBUG-notif] worker paste prompt off pkg=\${pkg}")
        return Result.success()
      }
      val clipped = text.trim().take(120)
      postNotification(
        "Message was cut off",
        "We only saw part of a message from \${title.ifBlank { appName }}. Tap to paste all of it.",
        "threatlens://scanner?prefill=\${Uri.encode(clipped)}"
      )
      Log.d(DEBUG_TAG, "[DEBUG-notif] worker prompt truncated pkg=\${pkg}")
      return Result.success()
    }

    if (result == null) return Result.success()
    Log.d(DEBUG_TAG, "[DEBUG-notif] worker classified pkg=\${pkg} cls=\${result.classification}")
    if (result.classification == "SAFE") return Result.success()
    val scanJson = buildScanJson(text, result)
    appendPendingScan(scanJson)
    Log.d(DEBUG_TAG, "[DEBUG-notif] worker persisted pkg=\${pkg}")
    if (result.classification == "PROMO" && !scannerSetting("promoAlerts")) {
      Log.d(DEBUG_TAG, "[DEBUG-notif] worker promo alert off pkg=\${pkg}")
      return Result.success()
    }
    val encoded = Base64.encodeToString(scanJson.toString().toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
    val deepLink = "threatlens://scan/result?data=\${Uri.encode(encoded)}"
    // Same wording as src/utils/alertText.ts.
    val (t, b) = when (result.classification) {
      "PROMO" -> Pair("Looks like a promo", "A message in \${appName} looks like an ad or offer.")
      "PHISHING" -> Pair("Possible phishing message", "A message in \${appName} looks like phishing. Tap to see why.")
      else -> Pair("Possible scam message", "A message in \${appName} looks like a scam. Tap to see why.")
    }
    postNotification(t, b, deepLink)
    Log.d(DEBUG_TAG, "[DEBUG-notif] worker alert posted pkg=\${pkg} cls=\${result.classification}")
    return Result.success()
  }

  // Scanner switches saved by the app; missing or unreadable settings mean on.
  private fun scannerSetting(key: String): Boolean {
    val raw = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getString(PREFS_SCANNER_SETTINGS, null) ?: return true
    return try {
      JSONObject(raw).optBoolean(key, true)
    } catch (_: Exception) {
      true
    }
  }

  private fun isAllowedPackage(pkg: String): Boolean {
    return ALLOWED_MESSAGING_PACKAGES.contains(pkg) || pkg.contains(".mms") || pkg.endsWith(".sms")
  }

  private fun getAppProcessState(): AppProcessState {
    val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val isAppActive = prefs.getBoolean(PREFS_APP_ACTIVE, false)
    val am = applicationContext.getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
    val process = am.runningAppProcesses
      ?.firstOrNull { it.processName == applicationContext.packageName }
      ?: return AppProcessState.NOT_RUNNING

    // The flag can be left true if the app died while open, so also check the
    // process is really in the foreground (the listener alone keeps it alive).
    val isForeground = process.importance == android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    return if (isAppActive && isForeground) {
      AppProcessState.ACTIVE
    } else {
      AppProcessState.ALIVE_IN_BACKGROUND
    }
  }

  private fun tryStartHeadlessTask(
    pkg: String,
    appName: String,
    title: String,
    text: String,
    isTruncated: Boolean,
    category: String,
    isOngoing: Boolean
  ): Boolean {
    return try {
      val intent = Intent(applicationContext, HeadlessNotificationTaskService::class.java).apply {
        putExtra(NotificationService.EXTRA_PACKAGE_NAME, pkg)
        putExtra(NotificationService.EXTRA_APP_NAME, appName)
        putExtra(NotificationService.EXTRA_TITLE, title)
        putExtra(NotificationService.EXTRA_TEXT, text)
        putExtra(NotificationService.EXTRA_IS_TRUNCATED, isTruncated)
        putExtra(NotificationService.EXTRA_CATEGORY, category)
        putExtra(NotificationService.EXTRA_IS_ONGOING, isOngoing)
      }
      HeadlessJsTaskService.acquireWakeLockNow(applicationContext)
      applicationContext.startService(intent)
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun isWorkerDuplicate(pkg: String, text: String): Boolean {
    val normalized = text.trim().lowercase()
    if (normalized.isEmpty()) {
      return false
    }

    val fingerprint = "\${pkg}::\${normalized}"
    val now = System.currentTimeMillis()
    synchronized(recentWorkerFingerprints) {
      recentWorkerFingerprints.entries.removeAll { now - it.value > WORKER_DEDUP_WINDOW_MS }
      if (recentWorkerFingerprints.containsKey(fingerprint)) {
        return true
      }
      recentWorkerFingerprints[fingerprint] = now
    }
    return false
  }

  private fun isNoise(title: String, text: String): Boolean {
    val c = "\$title\\n\$text".trim()
    return c.isBlank() || NOISE_PATTERNS.any { it.containsMatchIn(c) }
  }

  private fun isLowSignal(pkg: String, title: String, text: String): Boolean {
    val c = "\$title\\n\$text".trim()
    if (c.isBlank() || LOW_SIGNAL_PATTERNS.any { it.containsMatchIn(c) }) return true
    if (MESSAGING_PACKAGES_WITH_SHORT_FILTER.contains(pkg)) {
      val t = text.trim()
      if (MEDIA_ONLY.matches(t)) return true
      // Very short chat with no digits, unless it mentions a common lure.
      val words = t.split(Regex("""\\s+""")).filter { it.isNotEmpty() }
      if (words.size <= 3 && t.none { it.isDigit() } && !THREAT_KW.containsMatchIn(t)) return true
    }
    return false
  }

  data class NimResult(val classification: String, val confidence: Int,
    val explanation: String, val redFlags: List<String>, val suggestedActions: List<String>)

  private fun classifyWithNim(text: String, apiKey: String): NimResult? {
    for (model in NIM_MODELS) {
      try {
        val body = JSONObject().apply {
          put("model", model); put("temperature", 0.1); put("max_tokens", 400)
          put("chat_template_kwargs", JSONObject().put("enable_thinking", false))
          put("messages", JSONArray().apply {
            put(JSONObject().apply { put("role","system"); put("content", SYSTEM_PROMPT) })
            put(JSONObject().apply { put("role","user"); put("content","Message to classify:\\n\$text") })
          })
        }
        val conn = (URL(NIM_BASE_URL).openConnection() as HttpURLConnection).apply {
          requestMethod = "POST"
          setRequestProperty("Content-Type","application/json")
          setRequestProperty("Authorization","Bearer \$apiKey")
          connectTimeout = 15_000; readTimeout = 20_000; doOutput = true
        }
        OutputStreamWriter(conn.outputStream).use { it.write(body.toString()) }
        val code = conn.responseCode
        if (code == 429 || code == 503) continue
        if (code != 200) return null
        val content = JSONObject(conn.inputStream.bufferedReader().readText())
          .getJSONArray("choices").getJSONObject(0).getJSONObject("message").getString("content")
        return parseNimResponse(content)
      } catch (_: Exception) { continue }
    }
    return null
  }

  private fun parseNimResponse(raw: String): NimResult? = try {
    val t = raw.trim()
    val s = if (t.startsWith("{")) t else {
      val i = t.indexOf('{'); val j = t.lastIndexOf('}')
      if (i == -1 || j <= i) return null else t.substring(i, j + 1)
    }
    val o = JSONObject(s)
    val cls = when (o.optString("classification","SAFE").uppercase()) {
      "PROMO","SCAM","PHISHING" -> o.getString("classification").uppercase()
      else -> "SAFE"
    }
    fun arr(k: String) = mutableListOf<String>().apply {
      val a = o.optJSONArray(k); if (a != null) for (i in 0 until a.length()) add(a.getString(i))
    }
    NimResult(cls, o.optInt("confidence",75), o.optString("explanation",""),
      if (cls=="SAFE"||cls=="PROMO") emptyList() else arr("red_flags"),
      if (cls=="SAFE"||cls=="PROMO") emptyList() else arr("suggested_actions"))
  } catch (_: Exception) { null }

  private fun buildScanJson(text: String, r: NimResult) = JSONObject().apply {
    put("id", java.util.UUID.randomUUID().toString())
    put("timestamp", System.currentTimeMillis())
    put("classification", r.classification); put("confidence", r.confidence)
    put("messagePreview", text.take(100)); put("explanation", r.explanation)
    put("redFlags", JSONArray(r.redFlags)); put("suggestedActions", JSONArray(r.suggestedActions))
  }

  private fun appendPendingScan(result: JSONObject) {
    try {
      val file = File(applicationContext.filesDir, PENDING_SCANS_FILE)
      val existing = if (file.exists()) try { JSONArray(file.readText()) } catch (_:Exception) { JSONArray() } else JSONArray()
      val updated = JSONArray(); updated.put(result)
      for (i in 0 until existing.length()) updated.put(existing.get(i))
      file.writeText(updated.toString())
    } catch (_: Exception) {}
  }

  private fun postNotification(title: String, body: String, deepLink: String) {
    ensureChannel()
    val pi = PendingIntent.getActivity(applicationContext, deepLink.hashCode(),
      Intent(Intent.ACTION_VIEW, Uri.parse(deepLink)).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        setPackage(applicationContext.packageName)
      }, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    NotificationManagerCompat.from(applicationContext).notify(System.currentTimeMillis().toInt(),
      NotificationCompat.Builder(applicationContext, CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_stat_threatlens).setColor(0xFF83D0AE.toInt())
        .setContentTitle(title).setContentText(body)
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setAutoCancel(true).setContentIntent(pi).build())
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val mgr = applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (mgr.getNotificationChannel(CHANNEL_ID) != null) return
    mgr.createNotificationChannel(NotificationChannel(CHANNEL_ID, "Scam alerts", NotificationManager.IMPORTANCE_HIGH).apply {
      enableVibration(true); vibrationPattern = longArrayOf(0,250,250,250)
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
    })
  }
}
`;
}

// Sends a protected photo's waiting payload to the image registry (src/services/imageUploadQueue.ts).
// Runs when the phone is online, even with the app closed. Same retry rules as the JS side:
// no internet, 5xx, 429 and 401 retry; 400, 403 and 409 stop.
function imageUploadWorkerSource(packageName) {
  return `package ${packageName}

import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.io.File
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit
import org.json.JSONObject

class ImageUploadWorker(context: Context, params: WorkerParameters) : Worker(context, params) {

  companion object {
    const val WORK_NAME = "threatlens-image-upload"
    const val PENDING_FILE = "pending_upload.json"
    const val RESULT_FILE = "upload_result.json"
    private const val CHANNEL_ID = "threat-alerts"
    private const val PREFS_NAME = "threatlens_prefs"

    fun enqueue(context: Context, resetDelay: Boolean) {
      val request = OneTimeWorkRequestBuilder<ImageUploadWorker>()
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
        .build()
      val policy = if (resetDelay) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP
      WorkManager.getInstance(context).enqueueUniqueWork(WORK_NAME, policy, request)
    }

    fun writeResult(context: Context, state: String, watermarkId: String, reason: String) {
      File(context.filesDir, RESULT_FILE).writeText(
        JSONObject()
          .put("state", state)
          .put("watermarkId", watermarkId)
          .put("reason", reason)
          .put("at", System.currentTimeMillis())
          .toString()
      )
    }
  }

  override fun doWork(): Result {
    val file = File(applicationContext.filesDir, PENDING_FILE)
    // Nothing waiting: it was stopped, or a newer job already sent it.
    if (!file.exists()) return Result.success()

    val pending = try { JSONObject(file.readText()) } catch (_: Exception) { null }
    val url = pending?.optString("url").orEmpty()
    val body = pending?.optString("body").orEmpty()
    val watermarkId = pending?.optString("watermarkId").orEmpty()
    if (pending == null || url.isBlank() || body.isBlank()) {
      file.delete()
      return fail(watermarkId, "lost")
    }

    val code = try {
      val connection = (URL(url).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        doOutput = true
        connectTimeout = 15_000
        readTimeout = 20_000
        setRequestProperty("Content-Type", "application/json")
        val authorization = pending.optString("authorization")
        if (authorization.isNotBlank()) setRequestProperty("Authorization", authorization)
      }
      OutputStreamWriter(connection.outputStream).use { it.write(body) }
      connection.responseCode.also { connection.disconnect() }
    } catch (_: Exception) {
      // No internet or a timeout: try again later.
      return Result.retry()
    }

    return when (code) {
      in 200..299 -> {
        file.delete()
        writeResult(applicationContext, "uploaded", watermarkId, "")
        Result.success()
      }
      400, 403, 409 -> {
        file.delete()
        fail(watermarkId, code.toString())
      }
      // Server errors, rate limits, a wrong registry key: may pass later.
      else -> Result.retry()
    }
  }

  private fun fail(watermarkId: String, reason: String): Result {
    writeResult(applicationContext, "failed", watermarkId, reason)
    // In the app the Shield card says so; otherwise tell the user here.
    if (!isAppInForeground()) {
      postNotification(
        "We couldn't upload your protected photo",
        "Open ThreatLens to see why."
      )
    }
    return Result.success()
  }

  private fun isAppInForeground(): Boolean {
    val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    if (!prefs.getBoolean("app_active", false)) return false
    val am = applicationContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    val process = am.runningAppProcesses?.firstOrNull { it.processName == applicationContext.packageName }
    return process?.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  private fun postNotification(title: String, body: String) {
    val manager = applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL_ID) == null) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, "Scam alerts", NotificationManager.IMPORTANCE_HIGH)
      )
    }
    val deepLink = "threatlens://shield"
    val tapIntent = Intent(Intent.ACTION_VIEW, Uri.parse(deepLink)).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      setPackage(applicationContext.packageName)
    }
    val pendingIntent = PendingIntent.getActivity(
      applicationContext, deepLink.hashCode(), tapIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    try {
      NotificationManagerCompat.from(applicationContext).notify(
        System.currentTimeMillis().toInt(),
        NotificationCompat.Builder(applicationContext, CHANNEL_ID)
          .setSmallIcon(R.drawable.ic_stat_threatlens)
          .setColor(0xFF83D0AE.toInt())
          .setContentTitle(title)
          .setContentText(body)
          .setPriority(NotificationCompat.PRIORITY_HIGH)
          .setAutoCancel(true)
          .setContentIntent(pendingIntent)
          .build()
      )
    } catch (_: SecurityException) {
      // Notification permission was turned off; the Shield card still shows the failure.
    }
  }
}
`;
}

function withThreatLensNativeFiles(config) {
  return withDangerousMod(config, ['android', async config => {
    const projectRoot = config.modRequest.projectRoot;
    const packageName = getAndroidPackage(config);
    const packagePath = packageName.split('.');
    const javaDir = path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', ...packagePath);

    fs.mkdirSync(javaDir, { recursive: true });

    // White notification icon (Android tints it), one per screen density.
    const iconSourceDir = path.join(projectRoot, 'assets', 'notification-icon');
    const resDir = path.join(projectRoot, 'android', 'app', 'src', 'main', 'res');
    for (const density of fs.readdirSync(iconSourceDir)) {
      const target = path.join(resDir, density);
      fs.mkdirSync(target, { recursive: true });
      fs.copyFileSync(
        path.join(iconSourceDir, density, 'ic_stat_threatlens.png'),
        path.join(target, 'ic_stat_threatlens.png')
      );
    }

    writeFileIfChanged(
      path.join(javaDir, 'NotificationService.kt'),
      notificationServiceSource(packageName)
    );
    writeFileIfChanged(
      path.join(javaDir, 'NotificationModule.kt'),
      notificationModuleSource(packageName)
    );
    writeFileIfChanged(
      path.join(javaDir, 'NotificationPackage.kt'),
      notificationPackageSource(packageName)
    );
    writeFileIfChanged(
      path.join(javaDir, 'HeadlessNotificationTaskService.kt'),
      headlessTaskServiceSource(packageName)
    );
    writeFileIfChanged(
      path.join(javaDir, 'NotificationWorker.kt'),
      notificationWorkerSource(packageName)
    );
    writeFileIfChanged(
      path.join(javaDir, 'ImageUploadWorker.kt'),
      imageUploadWorkerSource(packageName)
    );

    return config;
  }]);
}

module.exports = function withThreatLensConfig(config) {
  config = withThreatLensManifest(config);
  config = withThreatLensMainApp(config);
  config = withThreatLensDependencies(config);
  config = withThreatLensNativeFiles(config);
  return config;
};
