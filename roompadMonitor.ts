/**
 * 룸패드 꺼짐 원인 추적(12-07) — 앱이 홈 화면으로 나가거나 꺼지는 현상 진단용.
 *
 * 1) JS 오류: 전역 오류 핸들러가 오류를 저장소에 먼저 남기고(앱이 죽어도 보존) 서버로 보고.
 * 2) 화면 이탈: 앱이 백그라운드로 가서 3초 안에 돌아오지 않으면 APP_BACKGROUND 보고(홈 버튼·다른 앱·화면 꺼짐).
 *    3초 안에 돌아온 순간 이탈(시스템 창이 잠깐 떴다 사라짐 등)은 경고하지 않고 APP_FOREGROUND 에 기록만 남긴다(12-27).
 * 3) 비정상 종료: 1분마다 '살아 있음'(시각·앱 상태·배터리)을 저장. 다시 켜질 때 마지막 기록이
 *    '화면에 떠 있던 상태'였다면 그 상태에서 프로세스가 죽은 것 → UNCLEAN_EXIT 보고
 *    (네이티브 오류·시스템 강제 종료·전원 꺼짐/방전 — 마지막 배터리로 방전 여부 판단).
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, type AppStateStatus } from "react-native";
import * as Battery from "expo-battery";
import * as Device from "expo-device";
import * as Updates from "expo-updates";
import { apiReportEvent, type RoompadEventKind } from "./roompadApi";
import { readPowerInfo } from "./batteryBackgroundTask";
import { getExitReasons, isDefaultHome } from "./modules/roompad-device";

const ALIVE_KEY = "@saok_roompad/alive";
const PENDING_ERROR_KEY = "@saok_roompad/pendingError";
/** 마지막으로 보고한 안드로이드 종료 기록 시각(중복 보고 방지) */
const EXIT_REASON_TS_KEY = "@saok_roompad/exitReasonTs";
/** 오래 꺼져 있다 다시 켜져도 꺼진 원인을 잃지 않게 30일까지 본다(12/11 스튜디오 10일 꺼짐 원인 유실 대응) */
const EXIT_REASON_LOOKBACK_MS = 30 * 24 * 3600 * 1000;
/**
 * 새벽 자동 새로고침(현지 시각 4시대, 하루 1회) — 오래 켜 둘수록 쌓이는 메모리 부담을 비우고(12-09 꺼짐 대응),
 * 받아 둔 OTA 업데이트도 이때 적용 → 현장 재시작 없이 반영.
 */
const NIGHTLY_REFRESH_HOUR = 4;
const NIGHTLY_CHECK_INTERVAL_MS = 10 * 60 * 1000;
/** 새로고침한 날짜(JS 재로드 뒤에도 기억해야 같은 시간대에 반복 재로드하지 않음) */
const NIGHTLY_DONE_KEY = "@saok_roompad/nightlyRefreshYmd";
/** 관리자 메뉴에서 설정 화면으로 나가는 것은 '화면 이탈' 경고에서 제외 */
const ADMIN_LEAVE_WINDOW_MS = 15 * 60 * 1000;
const ALIVE_INTERVAL_MS = 60 * 1000;
/** 시작 직후(권한 설정 화면 등)로 잠깐 나가는 것은 이탈로 보지 않음 */
const BACKGROUND_GRACE_AFTER_START_MS = 60 * 1000;
/**
 * 이 시간 안에 돌아오는 이탈은 경고하지 않는다(12-27). 더레브 태블릿 3대가 12/26부터 정각마다
 * 1초 미만으로 화면에서 벗어났다 돌아와 '화면 이탈' 경고가 하루 십여 건씩 쌓였다(앱 동작엔 영향 없음).
 * 너무 길면 백그라운드에서 앱이 멈춰(안드로이드 캐시 앱 동결) 경고가 늦어지므로 짧게 둔다.
 */
const BRIEF_BACKGROUND_MS = 3 * 1000;

type AliveRecord = {
  at: number;
  appState: string;
  batteryLevel: number | null;
  batteryState: string | null;
};

type ErrorRecord = { message: string; stack: string; isFatal: boolean; at: number };

let aliveTimer: ReturnType<typeof setInterval> | null = null;
let nightlyTimer: ReturnType<typeof setInterval> | null = null;
let adminLeaveUntil = 0;
let appStateSub: { remove: () => void } | null = null;
let startedAt = 0;
let monitoring = false;
let handlerInstalled = false;
/** 이전 실행 흔적 확인·APP_START 보고는 프로세스당 1회(재연결로 대시보드에 다시 들어와도 중복 X) */
let bootReported = false;

const appInfo = () => ({
  appVersion: Updates.runtimeVersion ?? null,
  runtimeVersion: Updates.runtimeVersion ?? null,
  updateId: Updates.updateId ?? null,
  deviceModel: Device.modelName ?? null,
  osVersion: Device.osVersion ?? null,
});

const safeReport = async (kind: RoompadEventKind, data: Record<string, unknown> = {}) => {
  try {
    const res = await apiReportEvent(kind, { ...data, appInfo: appInfo() });
    return !!res?.ok;
  } catch (e) {
    console.warn("[roompad][monitor] report failed:", kind, e);
    return false;
  }
};

const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);

const readBatteryLevelSafe = async (): Promise<number | null> => {
  try {
    const level = await Battery.getBatteryLevelAsync();
    return level != null && level >= 0 && level <= 1 ? level : null;
  } catch {
    return null;
  }
};

const writeAlive = async (appState: string) => {
  try {
    const [level, power] = await Promise.all([readBatteryLevelSafe(), readPowerInfo()]);
    const rec: AliveRecord = {
      at: Date.now(),
      appState,
      batteryLevel: level,
      batteryState: power.batteryState,
    };
    await AsyncStorage.setItem(ALIVE_KEY, JSON.stringify(rec));
    return rec;
  } catch {
    return null;
  }
};

const readJson = async <T,>(key: string): Promise<T | null> => {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};

/** 앱 시작 시 1회(index.ts) — 이후 발생하는 JS 오류를 잡는다. */
export function installRoompadErrorHandler() {
  if (handlerInstalled) return;
  const EU = (globalThis as unknown as {
    ErrorUtils?: {
      getGlobalHandler: () => (error: unknown, isFatal?: boolean) => void;
      setGlobalHandler: (h: (error: unknown, isFatal?: boolean) => void) => void;
    };
  }).ErrorUtils;
  if (!EU) return;
  handlerInstalled = true;
  const prev = EU.getGlobalHandler();
  EU.setGlobalHandler((error: unknown, isFatal?: boolean) => {
    const err = error as { message?: unknown; stack?: unknown } | undefined;
    const rec: ErrorRecord = {
      message: String(err?.message ?? error).slice(0, 500),
      stack: String(err?.stack ?? "").slice(0, 2000),
      isFatal: !!isFatal,
      at: Date.now(),
    };
    const callPrev = () => {
      try {
        prev?.(error, isFatal);
      } catch {
        /* noop */
      }
    };
    if (!isFatal) {
      void safeReport("JS_ERROR", { ...rec, occurredAtMs: rec.at });
      callPrev();
      return;
    }
    // 치명 오류: 저장소에 먼저 남기고(다음 실행 때 재보고) 짧게 전송 시도 후 기본 처리(앱 종료)
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      callPrev();
    };
    AsyncStorage.setItem(PENDING_ERROR_KEY, JSON.stringify(rec))
      .then(() => withTimeout(safeReport("JS_ERROR", { ...rec, occurredAtMs: rec.at }), 1500))
      .then((sent) => (sent ? AsyncStorage.removeItem(PENDING_ERROR_KEY) : undefined))
      .catch(() => undefined)
      .finally(finish);
    setTimeout(finish, 2500);
  });
}

/** 관리자 메뉴에서 태블릿 설정 등을 열기 직전에 호출 — 이어지는 화면 이탈을 정상으로 기록 */
export function markAdminLeave() {
  adminLeaveUntil = Date.now() + ADMIN_LEAVE_WINDOW_MS;
}

/** 안드로이드가 남긴 최근 종료 기록 중 아직 보고하지 않은 것을 보고 */
const reportExitReasons = async () => {
  try {
    const raw = await AsyncStorage.getItem(EXIT_REASON_TS_KEY);
    const since = Math.max(Number(raw) || 0, Date.now() - EXIT_REASON_LOOKBACK_MS);
    const list = (await getExitReasons(10)).filter((x) => x.timestamp > since).slice(0, 10);
    if (!list.length) return;
    const sent = await safeReport("EXIT_REASON", { exitReasons: list });
    if (sent) {
      const maxTs = Math.max(...list.map((x) => x.timestamp));
      await AsyncStorage.setItem(EXIT_REASON_TS_KEY, String(maxTs));
    }
  } catch (e) {
    console.warn("[roompad][monitor] exit reasons failed:", e);
  }
};

/**
 * 새벽 4시대 하루 1회: 새 OTA가 있으면 받아 두고, 업데이트 유무와 관계없이 앱(JS)을 새로고침한다.
 * - 메모리 정리 목적(키오스크 앱 일일 재시작). 몇 초 안에 같은 화면으로 돌아옴.
 * - 다음 시작의 APP_START 에 lastAppState="reload" 로 남아 리포트에서 '자동 새로고침'으로 구분된다.
 */
const maybeNightlyRefresh = async () => {
  try {
    if (__DEV__ || !Updates.isEnabled) return;
    const now = new Date();
    if (now.getHours() !== NIGHTLY_REFRESH_HOUR) return;
    const ymd = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    if ((await AsyncStorage.getItem(NIGHTLY_DONE_KEY)) === ymd) return;
    await AsyncStorage.setItem(NIGHTLY_DONE_KEY, ymd);
    try {
      const check = await Updates.checkForUpdateAsync();
      if (check.isAvailable) await Updates.fetchUpdateAsync();
    } catch (e) {
      console.warn("[roompad][monitor] nightly update check failed:", e);
    }
    // 재로드는 정상 동작 → 다음 시작 때 '비정상 종료'로 오인하지 않도록 기록
    await writeAlive("reload");
    await Updates.reloadAsync();
  } catch (e) {
    console.warn("[roompad][monitor] nightly refresh failed:", e);
  }
};

/** 보고 대기 중인 이탈(3초 안에 돌아오면 취소) */
let pendingBackgroundTimer: ReturnType<typeof setTimeout> | null = null;
let backgroundAt = 0;
let backgroundReported = false;

const clearPendingBackground = () => {
  if (pendingBackgroundTimer) {
    clearTimeout(pendingBackgroundTimer);
    pendingBackgroundTimer = null;
  }
};

const onAppStateChange = (next: AppStateStatus) => {
  if (!monitoring) return;
  if (next === "background") {
    void writeAlive("background");
    if (backgroundAt) return; // 이미 이탈 중
    backgroundAt = Date.now();
    backgroundReported = false;
    if (Date.now() - startedAt >= BACKGROUND_GRACE_AFTER_START_MS) {
      const adminInitiated = Date.now() < adminLeaveUntil;
      const leftAt = backgroundAt;
      clearPendingBackground();
      pendingBackgroundTimer = setTimeout(() => {
        pendingBackgroundTimer = null;
        if (!monitoring || backgroundAt !== leftAt) return;
        backgroundReported = true;
        void safeReport("APP_BACKGROUND", { occurredAtMs: leftAt, adminInitiated });
      }, BRIEF_BACKGROUND_MS);
    }
  } else if (next === "active") {
    adminLeaveUntil = 0;
    void writeAlive("active");
    if (!backgroundAt) return; // inactive → active 등 이탈 없이 돌아온 경우
    const awayMs = Date.now() - backgroundAt;
    const wasReported = backgroundReported;
    clearPendingBackground();
    backgroundAt = 0;
    backgroundReported = false;
    void safeReport("APP_FOREGROUND", {
      occurredAtMs: Date.now(),
      // 경고 없이 넘어간 순간 이탈은 기록으로만 남긴다(원인 추적용)
      message: wasReported ? `away ${Math.round(awayMs / 1000)}s` : `brief ${awayMs}ms`,
    });
  }
};

/**
 * 대시보드(기기 연결 상태)에 들어오면 시작.
 * 이전 실행의 흔적(미전송 오류·비정상 종료)을 먼저 보고하고, 살아 있음 기록을 시작한다.
 */
export async function startRoompadMonitoring() {
  if (monitoring) return;
  monitoring = true;
  startedAt = Date.now();

  if (!bootReported) {
    bootReported = true;
    const [prevAlive, pendingError] = await Promise.all([
      readJson<AliveRecord>(ALIVE_KEY),
      readJson<ErrorRecord>(PENDING_ERROR_KEY),
    ]);
    const last = {
      lastAliveAtMs: prevAlive?.at ?? null,
      lastAppState: prevAlive?.appState ?? null,
      lastBatteryLevel: prevAlive?.batteryLevel ?? null,
      lastBatteryState: prevAlive?.batteryState ?? null,
    };

    if (pendingError) {
      // 지난번 앱이 JS 오류로 종료됨(그때 전송 못 함) → 지금 보고
      const sent = await safeReport("JS_ERROR", { ...pendingError, occurredAtMs: pendingError.at, ...last });
      if (sent) await AsyncStorage.removeItem(PENDING_ERROR_KEY).catch(() => undefined);
    } else if (prevAlive && prevAlive.appState === "active") {
      // 화면에 떠 있던 상태에서 기록이 끊김 → 네이티브 오류·강제 종료·전원 꺼짐(방전) 중 하나
      await safeReport("UNCLEAN_EXIT", last);
    }
    await safeReport("APP_START", { ...last, isDefaultHome: isDefaultHome() });
    await reportExitReasons();
  }
  // 위 비동기 처리 중 중지됐으면 타이머를 걸지 않음
  if (!monitoring) return;

  const currentState = () => (AppState.currentState === "active" ? "active" : String(AppState.currentState));
  await writeAlive(currentState());
  if (!monitoring) return;
  aliveTimer = setInterval(() => {
    void writeAlive(currentState());
  }, ALIVE_INTERVAL_MS);
  appStateSub = AppState.addEventListener("change", onAppStateChange);
  nightlyTimer = setInterval(() => void maybeNightlyRefresh(), NIGHTLY_CHECK_INTERVAL_MS);
}

/**
 * 모니터링 중지. clearAlive=true 는 정상적인 연결 해제·세션 만료(다음 시작 때 비정상 종료로 오인하지 않게).
 */
export async function stopRoompadMonitoring(clearAlive = false) {
  monitoring = false;
  clearPendingBackground();
  backgroundAt = 0;
  backgroundReported = false;
  if (aliveTimer) {
    clearInterval(aliveTimer);
    aliveTimer = null;
  }
  if (nightlyTimer) {
    clearInterval(nightlyTimer);
    nightlyTimer = null;
  }
  appStateSub?.remove();
  appStateSub = null;
  if (clearAlive) await AsyncStorage.removeItem(ALIVE_KEY).catch(() => undefined);
}
