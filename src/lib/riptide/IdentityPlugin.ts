import { ManagedPlugin } from "@mercuryworkshop/scramjet-controller";
import type { Frame } from "@mercuryworkshop/scramjet-controller";
import {
  applyIdentity,
  getActiveProfile,
  getMode,
  hasUserAgentOverride,
  type IdentityProfile,
} from "./identity";
import { installWebRtcGuard } from "./membrane/webrtc";
import { installCanvasNoise } from "./membrane/canvasNoise";

function randomSessionSeed(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}


export class IdentityPlugin extends ManagedPlugin {
  
  private profile?: IdentityProfile;

  constructor(profile?: IdentityProfile) {
    super("riptide-identity", []);
    this.profile = profile;
  }

  install(frame: Frame): void {
    this.tap(frame.hooks.init.pre, (ctx) => {
      if (!ctx?.window) return;

      
      
      
      installWebRtcGuard(ctx.window);

      
      
      
      
      
      
      installCanvasNoise(ctx.window, randomSessionSeed());

      
      
      
      // Mirror mode leaves the real fingerprint alone — unless the user set a
      // custom user agent, which has to show up in JS as well as on the wire
      // (the mirrored profile's other fields are the real values anyway).
      if (getMode() !== "disguise" && !hasUserAgentOverride()) return;
      
      
      
      applyIdentity(ctx.window, this.profile ?? getActiveProfile());
    });
  }
}
