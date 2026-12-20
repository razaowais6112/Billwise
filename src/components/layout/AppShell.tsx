import { X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { errorMessage, setCurrency } from "../../lib/formatters";
import { api } from "../../lib/tauri";
import { Sidebar } from "./Sidebar";

export function AppShell({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.getSettings()
      .then((settings) => setCurrency(settings.currency))
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setReady(true));

    // Any failed backend call that a page doesn't handle itself ends up here,
    // so the user always sees why an action didn't work.
    function onUnhandled(event: PromiseRejectionEvent) {
      event.preventDefault();
      setError(errorMessage(event.reason));
    }
    window.addEventListener("unhandledrejection", onUnhandled);
    return () => window.removeEventListener("unhandledrejection", onUnhandled);
  }, []);

  return (
    <div className="flex min-h-screen bg-surface">
      <Sidebar />
      <main className="app-content min-w-0 flex-1 p-5">
        <div className="app-topbar mb-4 flex items-center justify-between border-b border-line pb-4">
          <div>
            <p className="text-xs font-semibold uppercase text-muted">Offline desktop invoicing</p>
            <p className="text-sm text-ink">Billwise keeps your billing data on this computer.</p>
          </div>
        </div>
        {ready ? children : <div className="panel p-4">Loading...</div>}
      </main>
      {error ? (
        <div role="alert" className="no-print fixed bottom-5 right-5 z-50 flex max-w-md items-start gap-3 rounded-md border border-line bg-white p-4 text-sm text-danger shadow-lg">
          <span className="flex-1">{error}</span>
          <button className="text-muted hover:text-ink" onClick={() => setError("")} aria-label="Dismiss error"><X size={16} /></button>
        </div>
      ) : null}
    </div>
  );
}
