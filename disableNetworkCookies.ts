/**
 * 모든 네트워크 요청에서 쿠키를 끈다 — 반드시 다른 어떤 모듈보다 먼저 import(index.ts 첫 줄).
 *
 * 왜: React Native(안드로이드)는 요청에 쿠키를 쓸 수 있을 때(withCredentials=true, XHR 기본값)
 * 안드로이드 CookieManager를 부르는데, 이게 WebView 엔진을 앱 프로세스에 불러온다.
 * 그러면 Play 스토어가 WebView를 업데이트할 때 안드로이드가 "stop com.google.android.webview
 * due to installPackageLI"로 룸패드를 강제 종료한다(12/7·12/8·12/19·12/20·12/22 꺼짐 원인).
 * 룸패드는 쿠키를 쓰지 않으므로(인증·서버 호출은 모두 토큰 헤더) 쿠키를 꺼서 WebView 로드를 막는다.
 *
 * 방식: send() 직전에 withCredentials=false로 고정 → 네이티브가 요청마다 CookieJar.NO_COOKIES를 써서
 * CookieManager에 닿지 않는다. fetch(whatwg-fetch)도 내부에서 XHR을 쓰므로 함께 적용된다.
 * (WebSocket은 별도로 쿠키를 읽지만 룸패드는 WebSocket을 쓰지 않는다.)
 */
type XhrLike = { withCredentials: boolean; send: (...args: unknown[]) => void };

const XHR = (globalThis as { XMLHttpRequest?: { prototype: XhrLike } }).XMLHttpRequest;

if (XHR && !(XHR.prototype as { __saokNoCookies?: boolean }).__saokNoCookies) {
  const originalSend = XHR.prototype.send;
  XHR.prototype.send = function (this: XhrLike, ...args: unknown[]) {
    try {
      this.withCredentials = false;
    } catch {
      // 일부 상태에서 설정이 막히더라도 요청 자체는 그대로 보낸다.
    }
    return originalSend.apply(this, args);
  };
  (XHR.prototype as { __saokNoCookies?: boolean }).__saokNoCookies = true;
}

export {};
