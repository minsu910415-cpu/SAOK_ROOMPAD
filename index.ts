// 쿠키 끄기(WebView 업데이트 때 함께 강제 종료되는 것 방지) — 어떤 요청보다 먼저 적용돼야 하므로 첫 줄
import "./disableNetworkCookies";
import "./batteryBackgroundTask";
import { installRoompadErrorHandler } from "./roompadMonitor";
import { registerRootComponent } from "expo";

import App from "./App";

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
// 앱 오류로 꺼질 때 원인을 남기기 위해 가장 먼저 설치(12-07 룸패드 꺼짐 추적)
installRoompadErrorHandler();
registerRootComponent(App);
