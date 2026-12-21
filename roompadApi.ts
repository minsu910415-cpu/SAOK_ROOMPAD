/**
 * ROOMPAD ↔ Cloud Functions 클라이언트.
 * 미인증 태블릿은 Firestore를 직접 접근하지 않고, 이 콜러블들을 통해서만 동작한다.
 * roompadValidatePin이 발급한 기기 세션 토큰(deviceToken)을 저장해 이후 호출에 사용.
 */
import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "./firebase";

const functionsInstance = getFunctions(app, "asia-northeast3");

let deviceToken: string | null = null;
export function setRoompadDeviceToken(token: string | null): void {
  deviceToken = token && token.trim() ? token.trim() : null;
}
export function getRoompadDeviceToken(): string | null {
  return deviceToken;
}

function callFn<T>(name: string) {
  const fn = httpsCallable(functionsInstance, name);
  return async (data: Record<string, unknown> = {}): Promise<T> => {
    const res = await fn(data);
    return res.data as T;
  };
}

export type RoompadRoomInfo = {
  name: string;
  coin_per_unit: number;
  booking_unit: string | null;
  time_unit_minutes: number;
  max_consecutive_hours: number;
  operating_start: string;
  operating_end: string;
};

export type RoompadValidateResult = {
  deviceToken: string;
  workspaceId: string;
  roomId: string;
  roomName: string;
  room: RoompadRoomInfo;
};

export type RoompadMembership = {
  id: string;
  user_id: string | null;
  company_name: string;
  room_number: string;
  role_in_company: string;
  coin_balance_free: number;
  coin_balance_paid: number;
};

export type RoompadBooking = {
  id: string;
  status: string;
  startMs: number;
  endMs: number;
  room_number?: string | null;
  company_name?: string | null;
};

/** PIN 검증 + 연결등록 + 세션 발급. 성공 시 deviceToken을 내부 저장한다. */
export async function apiValidatePin(pin: string): Promise<RoompadValidateResult> {
  const data = await callFn<RoompadValidateResult>("roompadValidatePin")({ pin });
  if (data && data.deviceToken) setRoompadDeviceToken(data.deviceToken);
  return data;
}

/** 워크인 전화(뒤 8자리) 조회 — 안전 필드만. */
export async function apiLookupMembership(
  phoneDigits8: string
): Promise<{ matched: boolean; membership?: RoompadMembership }> {
  return callFn<{ matched: boolean; membership?: RoompadMembership }>(
    "roompadLookupMembership"
  )({ deviceToken, phoneDigits8 });
}

/** 워크인 예약 + 코인 차감(서버 트랜잭션). */
export async function apiCreateBooking(params: {
  membershipId: string;
  startTimeMs: number;
  endTimeMs: number;
  deductCoin: number;
  /** 조회에 쓴 휴대폰 뒤 8자리 — 서버가 예약자(대표/추가 인원) 식별에 사용 */
  phoneDigits8?: string;
}): Promise<{
  ok: boolean;
  bookingId: string;
  usedFreeCoin: number;
  usedPaidCoin: number;
  nextFree: number;
  nextPaid: number;
}> {
  return callFn<{
    ok: boolean;
    bookingId: string;
    usedFreeCoin: number;
    usedPaidCoin: number;
    nextFree: number;
    nextPaid: number;
  }>("roompadCreateBooking")({ deviceToken, ...params });
}

/**
 * 배터리 레벨(0~1) 업데이트.
 * 백그라운드(헤드리스) 태스크는 메모리 토큰이 없을 수 있어, 저장소에서 읽은 토큰을
 * explicitToken으로 전달할 수 있게 한다.
 */
export async function apiUpdateBattery(
  batteryLevel: number,
  explicitToken?: string,
  extra?: {
    /** CHARGING | UNPLUGGED | FULL | UNKNOWN */
    batteryState?: string;
    lowPowerMode?: boolean;
    /** foreground(앱 화면) | background(백그라운드 태스크) */
    source?: "foreground" | "background";
  }
): Promise<{ ok: boolean }> {
  return callFn<{ ok: boolean }>("roompadUpdateBattery")({
    deviceToken: explicitToken ?? deviceToken,
    batteryLevel,
    ...(extra ?? {}),
  });
}

export type RoompadEventKind =
  | "APP_START"
  | "APP_BACKGROUND"
  | "APP_FOREGROUND"
  | "JS_ERROR"
  | "UNCLEAN_EXIT"
  | "EXIT_REASON";

/** 앱 이벤트(시작·화면 이탈·오류·비정상 종료 감지) 보고 — 꺼진 원인 추적용(12-07). */
export async function apiReportEvent(
  kind: RoompadEventKind,
  data: Record<string, unknown> = {},
  explicitToken?: string
): Promise<{ ok: boolean }> {
  const token = explicitToken ?? deviceToken;
  if (!token) return { ok: false };
  return callFn<{ ok: boolean }>("roompadReportEvent")({ deviceToken: token, kind, ...data });
}

/**
 * 관리 코드 확인(12-07, 홈 앱 전환) — 설정·연결 해지·태블릿 설정 진입 잠금.
 * code 없이 호출하면 지점에 코드가 설정돼 있는지만 확인한다(configured:false 면 잠금 없음).
 */
export async function apiVerifyAdminCode(code = ""): Promise<{ ok: boolean; configured: boolean }> {
  return callFn<{ ok: boolean; configured: boolean }>("roompadVerifyAdminCode")({ deviceToken, code });
}

/** 룸패드 자가 연결 해제 + 세션 폐기. */
export async function apiDisconnect(): Promise<{ ok: boolean }> {
  const res = await callFn<{ ok: boolean }>("roompadDisconnect")({ deviceToken });
  setRoompadDeviceToken(null);
  return res;
}

export type RoompadRoomState = {
  is_roompad_active: boolean;
  room: RoompadRoomInfo;
  /** unchanged=true면 생략됨(이전 목록 유지) */
  bookings?: RoompadBooking[];
  /** 서버 예약 변경 표시값 — 다음 폴링에 knownRev로 보내면 변경 없을 때 예약 조회를 생략 */
  rev?: number;
  unchanged?: boolean;
};

/**
 * 룸 상태 + 예약현황(표시/중복체크용). 폴링 시 세션이 자동 갱신된다.
 * [비용 12-21] dayStartMs(보고 있는 날 0시)를 보내면 그날 예약만, knownRev가 서버 값과 같으면 예약 없이 응답.
 */
export async function apiGetRoomState(params: { dayStartMs?: number; knownRev?: number } = {}): Promise<RoompadRoomState> {
  return callFn<RoompadRoomState>("roompadGetRoomState")({
    deviceToken,
    ...(params.dayStartMs ? { dayStartMs: params.dayStartMs } : {}),
    ...(params.knownRev ? { knownRev: params.knownRev } : {}),
  });
}
