import { ArchiveRestore, Database, Download, FolderOpen, RefreshCw } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { NumberField } from "../components/common/NumberField";
import { PageHeader } from "../components/common/PageHeader";
import { exportTableCsv, pickBackupFile, pickFolder, showInFolder } from "../lib/files";
import { daysSince, errorMessage, today } from "../lib/formatters";
import { api } from "../lib/tauri";
import type { DatabaseInfo, ExportKind, Settings } from "../types";

const EXPORTS: Array<{ kind: ExportKind; label: string }> = [
  { kind: "invoices", label: "Invoices" },
  { kind: "invoice_items", label: "Invoice items" },
  { kind: "payments", label: "Payments" },
  { kind: "credit_notes", label: "Credit notes" },
  { kind: "customers", label: "Customers" },
  { kind: "products", label: "Products & services" },
  { kind: "stock_movements", label: "Stock history" }
];

export function BackupPage() {
  const [info, setInfo] = useState<DatabaseInfo>();
  const [settings, setSettings] = useState<Settings>();
  const [targetFolder, setTargetFolder] = useState("");
  const [sourceFile, setSourceFile] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load() {
    const [infoRow, settingsRow] = await Promise.all([api.getDatabaseInfo(), api.getSettings()]);
    setInfo(infoRow);
    setSettings(settingsRow);
    setTargetFolder((current) => current || settingsRow.autoBackupFolder || "");
  }

  useEffect(() => {
    void load();
  }, []);

  async function run(task: () => Promise<string | null | undefined>) {
    setMessage("");
    setError("");
    try {
      const result = await task();
      if (result) setMessage(result);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function backup(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      if (!targetFolder) return "Choose a folder first.";
      const result = await api.createBackup(targetFolder);
      await load();
      return `Backup created: ${result.backupPath}`;
    });
  }

  function restore(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      if (!sourceFile) return "Choose a backup file first.";
      const confirmed = window.confirm("Restore will replace ALL current Billwise data with the backup. A safety copy of the current data is made first. Continue?");
      if (!confirmed) return null;
      const result = await api.restoreBackup(sourceFile);
      await load();
      return `Database restored. Safety copy of the previous data: ${result.safetyBackupPath}`;
    });
  }

  function saveAutoBackup(patch: Partial<Settings>) {
    if (!settings) return;
    void run(async () => {
      const saved = await api.updateSettings({ ...settings, ...patch });
      setSettings(saved);
      return saved.autoBackupEnabled ? `Automatic backups on: daily (when Billwise starts) to ${saved.autoBackupFolder}, keeping the last ${saved.autoBackupKeep}.` : "Automatic backups turned off.";
    });
  }

  const lastBackupDays = daysSince(settings?.lastBackupAt);

  return (
    <>
      <PageHeader title="Backup & Restore" description="Keep copies of your billing data, restore from a copy, and export to Excel/CSV." actions={<button className="btn" onClick={load}><RefreshCw size={16} /> Refresh</button>} />
      <section className="panel mb-5 p-4">
        <h2 className="mb-3 flex items-center gap-2 font-semibold"><Database size={18} /> Database</h2>
        <p className="break-all text-sm"><strong>Path:</strong> {info?.databasePath}</p>
        <p className={`mt-1 text-sm ${lastBackupDays > 7 ? "font-semibold text-danger" : "text-muted"}`}>
          <strong>Last backup:</strong> {settings?.lastBackupAt ? `${settings.lastBackupAt} (${lastBackupDays === 0 ? "today" : `${lastBackupDays} days ago`})` : "never"}
        </p>
      </section>

      <div className="grid gap-5 md:grid-cols-2">
        <form className="panel p-4" onSubmit={backup}>
          <h2 className="mb-3 font-semibold">Create backup now</h2>
          <span className="label">backup folder</span>
          <div className="mt-1 flex gap-2">
            <input className="field" value={targetFolder} onChange={(e) => setTargetFolder(e.target.value)} placeholder="Choose a folder (a USB drive or cloud-synced folder is best)" />
            <button type="button" className="btn shrink-0" onClick={async () => { const folder = await pickFolder("Choose backup folder"); if (folder) setTargetFolder(folder); }}><FolderOpen size={16} /> Browse</button>
          </div>
          <button className="btn btn-primary mt-4" type="submit"><ArchiveRestore size={16} /> Create Backup</button>
        </form>
        <form className="panel p-4" onSubmit={restore}>
          <h2 className="mb-3 font-semibold">Restore backup</h2>
          <span className="label">backup file (.db)</span>
          <div className="mt-1 flex gap-2">
            <input className="field" value={sourceFile} onChange={(e) => setSourceFile(e.target.value)} placeholder="Choose a billing-backup-….db file" />
            <button type="button" className="btn shrink-0" onClick={async () => { const file = await pickBackupFile(); if (file) setSourceFile(file); }}><FolderOpen size={16} /> Browse</button>
          </div>
          <button className="btn btn-danger mt-4" type="submit">Restore Backup</button>
        </form>
      </div>

      {settings ? (
        <section className="panel mt-5 p-4">
          <h2 className="mb-3 font-semibold">Automatic backups</h2>
          <div className="grid gap-3 md:grid-cols-[auto_1fr_140px_auto] md:items-end">
            <label className="flex items-center gap-2 text-sm md:pb-2">
              <input type="checkbox" checked={settings.autoBackupEnabled} onChange={(e) => setSettings({ ...settings, autoBackupEnabled: e.target.checked })} />
              Back up once a day
            </label>
            <label>
              <span className="label">folder</span>
              <div className="mt-1 flex gap-2">
                <input className="field" value={settings.autoBackupFolder ?? ""} onChange={(e) => setSettings({ ...settings, autoBackupFolder: e.target.value })} />
                <button type="button" className="btn shrink-0" onClick={async () => { const folder = await pickFolder("Choose automatic backup folder"); if (folder) setSettings({ ...settings, autoBackupFolder: folder }); }}><FolderOpen size={16} /></button>
              </div>
            </label>
            <label><span className="label">keep last</span><NumberField min={1} max={365} step={1} value={settings.autoBackupKeep} onChange={(autoBackupKeep) => setSettings({ ...settings, autoBackupKeep: Math.round(autoBackupKeep) })} /></label>
            <button type="button" className="btn btn-primary" onClick={() => saveAutoBackup({})}>Save</button>
          </div>
          <p className="mt-2 text-xs text-muted">Runs when Billwise starts if the last backup is older than a day. Only automatic copies (billing-autobackup-…) are deleted when there are more than you keep; your manual backups are never removed.</p>
        </section>
      ) : null}

      <section className="panel mt-5 p-4">
        <h2 className="mb-3 font-semibold">Export to Excel / CSV</h2>
        <div className="flex flex-wrap gap-2">
          {EXPORTS.map(({ kind, label }) => (
            <button
              key={kind}
              className="btn"
              onClick={() =>
                run(async () => {
                  const result = await exportTableCsv(kind, `billwise-${kind}-${today()}.csv`);
                  if (!result) return null;
                  await showInFolder(result.path);
                  return `Exported ${result.count} rows to ${result.path}`;
                })
              }
            >
              <Download size={14} /> {label}
            </button>
          ))}
        </div>
      </section>

      {message ? <div className="panel mt-5 break-all p-4 text-sm text-positive">{message}</div> : null}
      {error ? <div className="panel mt-5 break-all p-4 text-sm text-danger">{error}</div> : null}
    </>
  );
}
