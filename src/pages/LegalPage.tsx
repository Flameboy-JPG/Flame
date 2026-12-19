import { useSearchParams } from "react-router-dom";
import LegalSection from "../components/Legal";
import { FERN_PAGE } from "../lib/ui";

// Where the browser check's gate sends someone who pressed its privacy or
// terms link before they were through (/legal?doc=terms): the site is not
// served to a browser until it passes, so the link waits for the pass.
export default function LegalPage() {
  const [params] = useSearchParams();
  return (
    <div className="h-full overflow-y-auto bg-(--bg)">
      <div className={__FERN__ ? FERN_PAGE : "mx-auto w-full max-w-3xl p-4"}>
        <LegalSection initial={params.get("doc") === "terms" ? "terms" : "privacy"} />
      </div>
    </div>
  );
}
