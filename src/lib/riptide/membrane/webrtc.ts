

import { asNative, installNativeToString } from "./nativize";

export function installWebRtcGuard(win: Window): void {
  installNativeToString(win); 
  const w = win as unknown as {
    RTCPeerConnection?: typeof RTCPeerConnection;
    webkitRTCPeerConnection?: typeof RTCPeerConnection;
  };

  for (const key of ["RTCPeerConnection", "webkitRTCPeerConnection"] as const) {
    const real = w[key];
    if (!real) continue;
    try {
      const guarded = new Proxy(real, {
        construct(target, args) {
          
          
          
          const config = { ...(args[0] as RTCConfiguration | undefined), iceTransportPolicy: "relay" as const };
          return new target(config);
        },
      });
      asNative(guarded, `function ${key}() { [native code] }`);
      Object.defineProperty(win, key, {
        value: guarded,
        writable: true,
        configurable: true,
      });
    } catch {
      
    }
  }
}
