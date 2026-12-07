import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";

export type ExitReasonInfo = {
  reason: number;
  status: number;
  importance: number;
  timestamp: number;
  description: string;
  pssKb: number;
  rssKb: number;
  processName: string;
};

type NativeRoompadDevice = {
  getExitReasons(max: number): Promise<ExitReasonInfo[]>;
  isDefaultHome(): boolean;
};

// 네이티브 모듈이 없는 빌드(구버전·웹·iOS)에서도 앱이 죽지 않도록 선택적으로 불러온다.
const native = Platform.OS === "android" ? requireOptionalNativeModule<NativeRoompadDevice>("RoompadDevice") : null;

export const isRoompadDeviceAvailable = () => native != null;

export async function getExitReasons(max = 10): Promise<ExitReasonInfo[]> {
  if (!native) return [];
  try {
    return await native.getExitReasons(max);
  } catch {
    return [];
  }
}

/** null = 확인 불가(모듈 없음) */
export function isDefaultHome(): boolean | null {
  if (!native) return null;
  try {
    return native.isDefaultHome();
  } catch {
    return null;
  }
}
