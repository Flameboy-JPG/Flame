import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ShieldAlert } from "lucide-react";
import ModTools from "../components/ModTools";
import { ME_REFRESHED, getMe, getModAccess, getMyPermissions } from "../lib/me";
import { getSessionToken } from "../lib/session";

interface Viewer {
  perms: number;
  meId: string | null;
  panel: boolean;
}

export default function Mod() {
  const [params] = useSearchParams();
  const token = useMemo(() => getSessionToken(), []);
  const authHeaders = useMemo(
    (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}),
    [token],
  );
  const [viewer, setViewer] = useState<Viewer | null>(
    token ? null : { perms: 0, meId: null, panel: false },
  );

  useEffect(() => {
    if (!token) return;
    let stale = false;
    const load = () => {
      // An answer the server could not give reads as "no", as before.
      const orNull = <T,>(p: Promise<T | null>) => p.catch(() => null);
      void Promise.all([
        orNull(getMyPermissions()),
        orNull(getMe()),
        orNull(getModAccess()),
      ]).then(([perms, me, access]) => {
        if (stale) return;
        void access;
        const next = {
          perms: perms?.permissions ?? 0,
          meId: me?.id ?? null,
          panel: false,
        };
        // A refresh that changed nothing must not re-render the whole panel.
        setViewer((v) =>
          v && v.perms === next.perms && v.meId === next.meId && v.panel === next.panel ? v : next,
        );
      });
    };
    load();
    window.addEventListener(ME_REFRESHED, load);
    return () => {
      stale = true;
      window.removeEventListener(ME_REFRESHED, load);
    };
  }, [token]);

  if (!viewer) {
    return (
      <div className="flex h-full w-full items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-(--border-2) border-t-(--accent)" />
      </div>
    );
  }

  if (!viewer.panel) {
    return (
      <div className="flex h-full w-full items-center justify-center p-4">
        <div className="w-full max-w-sm rounded-xl border border-(--border-4) bg-(--bg-2) p-3 text-center">
          <ShieldAlert size={16} className="mx-auto mb-2 text-(--text-muted)" />
          <p className="text-sm font-semibold text-(--bright-text)">Staff only</p>
          <p className="mt-1 text-xs text-(--text-muted)">
            The mod panel opens for staff roles and for anyone who can read the log channels.
          </p>
        </div>
      </div>
    );
  }

  return (
    <ModTools
      variant="page"
      authHeaders={authHeaders}
      myPerms={viewer.perms}
      meId={viewer.meId}
      onClose={() => {}}
      initialUser={params.get("u") ?? undefined}
    />
  );
}
