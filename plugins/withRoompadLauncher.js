/**
 * 룸패드를 안드로이드 '홈 앱(런처)'으로 지정 가능하게 하는 설정 플러그인(12-07).
 * MainActivity 에 HOME·DEFAULT 카테고리 intent-filter 를 추가한다.
 *  → 태블릿에서 홈 앱으로 '룸패드'를 고르면, 앱이 꺼지거나 홈 버튼을 눌러도 룸패드 화면으로 돌아오고
 *    재부팅 후에도 자동으로 켜진다.
 */
const { withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

module.exports = function withRoompadLauncher(config) {
  return withAndroidManifest(config, (cfg) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    activity.$["android:launchMode"] = "singleTask";
    const filters = activity["intent-filter"] || (activity["intent-filter"] = []);
    const hasHome = filters.some((f) => (f.category || []).some((c) => c.$["android:name"] === "android.intent.category.HOME"));
    if (!hasHome) {
      filters.push({
        action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
        category: [
          { $: { "android:name": "android.intent.category.HOME" } },
          { $: { "android:name": "android.intent.category.DEFAULT" } },
        ],
      });
    }
    return cfg;
  });
};
