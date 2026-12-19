import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import PlayHub from "../components/play/PlayHub";

/** `?c=` is a code from a shared link. `?m=` is the open match, kept in the address so a
 * reload lands back in it. */
export default function Play() {
  const [params, setParams] = useSearchParams();
  const code = params.get("c");
  const onOpen = useCallback(
    (id: string | null, next?: string | null) => {
      const keep = next ?? code;
      setParams(id ? { m: id, ...(keep ? { c: keep } : {}) } : {}, { replace: true });
    },
    [code, setParams],
  );
  return <PlayHub matchId={params.get("m")} code={code} onOpen={onOpen} />;
}
