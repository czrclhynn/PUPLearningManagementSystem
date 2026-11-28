import { useState } from "react";
import { Download } from "lucide-react";
import { api, ApiError, errorMessage } from "../../app/api";
import { toast } from "../../components/ui/Toast";

export function DownloadFileButton({
  path,
  fileName,
  onSessionExpired,
}: {
  path: string;
  fileName: string;
  onSessionExpired: () => void;
}) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const { url } = await api<{ url: string; file_name: string }>(path);
      // Defence in depth: only follow https links returned by the API.
      if (new URL(url).protocol !== "https:") throw new Error("The download link is invalid.");
      window.location.assign(url);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else toast(errorMessage(failure), "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className="btn tertiary small"
      aria-label={`Download ${fileName}`}
      disabled={busy}
      onClick={() => void download()}
    >
      <Download size={15} /> {busy ? "Preparing…" : "Download file"}
    </button>
  );
}
