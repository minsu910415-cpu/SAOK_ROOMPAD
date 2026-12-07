package expo.modules.roompaddevice

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * 룸패드 기기 정보(12-07)
 * - getExitReasons: 안드로이드가 기록한 최근 앱 종료 사유(Android 11+, ApplicationExitInfo)
 * - isDefaultHome: 룸패드가 기본 홈 앱으로 지정돼 있는지
 */
class RoompadDeviceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RoompadDevice")

    AsyncFunction("getExitReasons") { max: Int ->
      val ctx = appContext.reactContext ?: return@AsyncFunction emptyList<Map<String, Any?>>()
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return@AsyncFunction emptyList<Map<String, Any?>>()
      val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        ?: return@AsyncFunction emptyList<Map<String, Any?>>()
      val list: List<ApplicationExitInfo> = try {
        am.getHistoricalProcessExitReasons(ctx.packageName, 0, max.coerceIn(1, 20))
      } catch (e: Exception) {
        emptyList()
      }
      list.map { info ->
        mapOf(
          "reason" to info.reason,
          "status" to info.status,
          "importance" to info.importance,
          "timestamp" to info.timestamp.toDouble(),
          "description" to (info.description ?: ""),
          "pssKb" to info.pss.toDouble(),
          "rssKb" to info.rss.toDouble(),
          "processName" to (info.processName ?: "")
        )
      }
    }

    Function("isDefaultHome") {
      val ctx = appContext.reactContext ?: return@Function false
      try {
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        val res = ctx.packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
        res?.activityInfo?.packageName == ctx.packageName
      } catch (e: Exception) {
        false
      }
    }
  }
}
