import { Download, FileUp, Upload, X } from "lucide-react";
import { ChangeEvent, useRef, useState } from "react";
import { CUSTOMER_FIELDS, mapRows, parseCsv, PRODUCT_FIELDS, templateRows } from "../../lib/csvImport";
import { saveCsvFromRows } from "../../lib/files";
import { errorMessage } from "../../lib/formatters";
import { api } from "../../lib/tauri";
import type { ImportSummary } from "../../types";

type Kind = "products" | "customers";

const COPY: Record<Kind, { title: string; noun: string; matchHelp: string }> = {
  products: {
    title: "Import products & services",
    noun: "products",
    matchHelp: "A row whose name matches an existing product updates it (handy for price changes). Empty cells keep the current value. A Stock number turns on stock tracking and sets the count to that number, so only fill it in when you have just counted."
  },
  customers: {
    title: "Import customers",
    noun: "customers",
    matchHelp: "A row matching an existing customer by GSTIN, then phone, then name updates that customer. Empty cells keep the current value."
  }
};

const ACTION_STYLE: Record<string, string> = {
  create: "text-positive",
  update: "text-brand",
  unchanged: "text-muted",
  error: "text-danger"
};

export function ImportDialog({ kind, onClose, onImported }: { kind: Kind; onClose: () => void; onImported: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<Array<Record<string, string | number>>>([]);
  const [columns, setColumns] = useState<{ recognized: string[]; ignored: string[] }>({ recognized: [], ignored: [] });
  const [preview, setPreview] = useState<ImportSummary>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fields = kind === "products" ? PRODUCT_FIELDS : CUSTOMER_FIELDS;
  const call = kind === "products" ? api.importProducts : api.importCustomers;

  async function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");
    setPreview(undefined);
    setFileName(file.name);
    if (/\.xlsx?$/i.test(file.name)) {
      setError("This is an Excel workbook. In Excel choose File → Save As → \"CSV UTF-8 (Comma delimited)\", then pick that file.");
      return;
    }
    try {
      const mapped = mapRows(parseCsv(await file.text()), fields);
      if (mapped.missingRequired.length) {
        setError(`No "${mapped.missingRequired.join(", ")}" column found. The first row must contain column names. Download the template to see the expected layout.`);
        return;
      }
      if (!mapped.rows.length) {
        setError("The file has column names but no rows.");
        return;
      }
      setRows(mapped.rows);
      setColumns({ recognized: mapped.recognized, ignored: mapped.ignored });
      setBusy(true);
      setPreview(await call(mapped.rows, false));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    setBusy(true);
    setError("");
    try {
      const result = await call(rows, true);
      setPreview(result);
      onImported();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const toSave = preview ? preview.created + preview.updated : 0;
  const ordered = preview ? [...preview.results].sort((a, b) => Number(b.action === "error") - Number(a.action === "error") || a.line - b.line) : [];

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-labelledby="import-title">
      <div className="panel flex max-h-[90vh] w-full max-w-3xl flex-col p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="import-title" className="text-lg font-bold">{COPY[kind].title}</h2>
            <p className="mt-1 text-sm text-muted">Upload a CSV file (from Excel, Google Sheets, Tally or another billing app). Nothing is saved until you confirm.</p>
          </div>
          <button className="text-muted hover:text-ink" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <input ref={fileRef} type="file" accept=".csv,text/csv,.txt,.xlsx,.xls" className="hidden" onChange={chooseFile} />
          <button className="btn btn-primary" onClick={() => fileRef.current?.click()} disabled={busy}><FileUp size={16} /> {fileName ? "Choose another file" : "Choose CSV file"}</button>
          <button className="btn" onClick={() => void saveCsvFromRows(`billwise-${kind}-template.csv`, templateRows(fields)).catch((err) => setError(errorMessage(err)))}>
            <Download size={16} /> Download template
          </button>
        </div>
        <p className="mt-2 text-xs text-muted">
          Columns: {fields.map((f) => f.label).join(", ")}. Only <strong>Name</strong> is required, and common alternatives (e.g. "Item Name", "Rate", "Mobile No") are recognised. {COPY[kind].matchHelp}
        </p>

        {error ? <p className="mt-3 rounded-md bg-danger/10 p-3 text-sm text-danger">{error}</p> : null}

        {preview ? (
          <>
            <div className="mt-4 text-sm">
              <p><strong>{fileName}</strong>: {rows.length} rows. Using columns: {columns.recognized.join(", ")}{columns.ignored.length ? <span className="text-muted">. Ignored: {columns.ignored.join(", ")}</span> : null}</p>
              <div className="mt-2 flex flex-wrap gap-4">
                <span className="text-positive">{preview.created} new</span>
                <span className="text-brand">{preview.updated} updated</span>
                <span className="text-muted">{preview.unchanged} unchanged</span>
                <span className="text-danger">{preview.errors} with problems{preview.errors ? (preview.applied ? " (skipped)" : " (will be skipped)") : ""}</span>
              </div>
            </div>
            <div className="mt-3 min-h-0 flex-1 overflow-auto rounded-md border border-line">
              <table className="table w-full">
                <thead className="sticky top-0"><tr><th>Line</th><th>Name</th><th>Result</th><th>Details</th></tr></thead>
                <tbody>
                  {ordered.map((row) => (
                    <tr key={row.line}>
                      <td>{row.line}</td>
                      <td>{row.name || <span className="text-muted">(blank)</span>}</td>
                      <td className={`font-semibold capitalize ${ACTION_STYLE[row.action]}`}>{row.action === "create" ? "new" : row.action}</td>
                      <td className="text-muted">{row.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              {preview.applied ? (
                <>
                  <span className="mr-auto text-sm text-positive">Saved {preview.created} new and {preview.updated} updated {COPY[kind].noun}.</span>
                  <button className="btn btn-primary" onClick={onClose}>Done</button>
                </>
              ) : (
                <>
                  <button className="btn" onClick={onClose}>Cancel</button>
                  <button className="btn btn-primary" onClick={apply} disabled={busy || toSave === 0}><Upload size={16} /> Import {toSave} {COPY[kind].noun}</button>
                </>
              )}
            </div>
          </>
        ) : busy ? <p className="mt-4 text-sm text-muted">Checking rows…</p> : null}
      </div>
    </div>
  );
}
