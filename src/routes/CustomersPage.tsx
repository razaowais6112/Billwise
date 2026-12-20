import { BookOpen, Download, RefreshCw, Save, Upload, UserPlus, X } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ImportDialog } from "../components/common/ImportDialog";
import { PageHeader } from "../components/common/PageHeader";
import { exportTableCsv } from "../lib/files";
import { errorMessage, money, today } from "../lib/formatters";
import { INDIAN_STATES, stateFromGstin, stateName } from "../lib/states";
import { api } from "../lib/tauri";
import type { Customer } from "../types";

const empty: Partial<Customer> = { name: "", phone: "", email: "", address: "", gstin: "", state: "" };

export function CustomersPage() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [form, setForm] = useState<Partial<Customer>>(empty);
  const [editingId, setEditingId] = useState<number>();
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [importing, setImporting] = useState(false);

  async function load() {
    setCustomers(await api.listCustomers(query));
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function resetForm() {
    setForm(empty);
    setEditingId(undefined);
    setMessage("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    if (!form.name?.trim()) return setMessage("Customer name is required.");
    const input = { name: form.name, phone: form.phone ?? "", email: form.email ?? "", address: form.address ?? "", gstin: form.gstin ?? "", state: form.state ?? "" };
    try {
      if (editingId) await api.updateCustomer({ id: editingId, input });
      else await api.createCustomer(input);
      resetForm();
      await load();
    } catch (err) {
      setMessage(errorMessage(err));
    }
  }

  const totalDue = customers.reduce((sum, customer) => sum + customer.outstandingBalance, 0);

  return (
    <>
      <PageHeader title="Customers" description="Customer details, balances due and credit. Open a customer's ledger for their full account." actions={
          <>
            <button className="btn" onClick={() => setImporting(true)}><Upload size={16} /> Import CSV</button>
            <button className="btn" onClick={() => void exportTableCsv("customers", `billwise-customers-${today()}.csv`)}><Download size={16} /> Export CSV</button>
            <button className="btn" onClick={load}><RefreshCw size={16} /> Refresh</button>
          </>
        } />
      {importing ? <ImportDialog kind="customers" onClose={() => setImporting(false)} onImported={() => void load()} /> : null}
      <div className="grid gap-5 lg:grid-cols-[360px_1fr]">
        <form className="panel h-fit p-4" onSubmit={submit}>
          <h2 className="mb-4 flex items-center justify-between font-semibold">
            <span className="flex items-center gap-2"><UserPlus size={18} /> {editingId ? "Edit customer" : "Add customer"}</span>
            {editingId ? <button type="button" className="text-muted hover:text-ink" onClick={resetForm} aria-label="Stop editing"><X size={16} /></button> : null}
          </h2>
          <Field label="name" value={form.name} onChange={(name) => setForm({ ...form, name })} />
          <Field label="phone" value={form.phone} onChange={(phone) => setForm({ ...form, phone })} />
          <Field label="email" value={form.email} onChange={(email) => setForm({ ...form, email })} />
          <Field
            label="GSTIN (optional)"
            value={form.gstin}
            maxLength={15}
            onChange={(value) => {
              const gstin = value.toUpperCase();
              setForm({ ...form, gstin, state: form.state || stateFromGstin(gstin) });
            }}
          />
          <label className="mb-3 block">
            <span className="label">state</span>
            <select className="field mt-1" value={form.state ?? ""} onChange={(e) => setForm({ ...form, state: e.target.value })}>
              <option value="">Not set</option>
              {INDIAN_STATES.map((state) => <option key={state.code} value={state.code}>{state.code} · {state.name}</option>)}
            </select>
          </label>
          <label className="mb-3 block">
            <span className="label">address</span>
            <textarea className="field mt-1 min-h-24" value={form.address ?? ""} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          </label>
          {message ? <p className="mb-3 text-sm text-danger">{message}</p> : null}
          <button className="btn btn-primary" type="submit"><Save size={16} /> Save Customer</button>
        </form>
        <section className="panel overflow-hidden">
          <form className="flex gap-2 border-b border-line p-3" onSubmit={(e) => { e.preventDefault(); void load(); }}>
            <input className="field" placeholder="Search name, phone, email or GSTIN" value={query} onChange={(e) => setQuery(e.target.value)} />
            <button className="btn" type="submit">Search</button>
          </form>
          <table className="table w-full">
            <thead><tr><th>Name</th><th>Phone</th><th>GSTIN</th><th>State</th><th className="text-right">Due</th><th className="text-right">Credit</th><th /></tr></thead>
            <tbody>
              {customers.map((customer) => (
                <tr key={customer.id} className={!customer.isActive ? "opacity-50" : ""}>
                  <td><Link className="font-semibold text-brand hover:underline" to={`/customers/${customer.id}`}>{customer.name}</Link></td>
                  <td>{customer.phone}</td>
                  <td>{customer.gstin}</td>
                  <td>{stateName(customer.state)}</td>
                  <td className={`text-right ${customer.outstandingBalance > 0 ? "font-semibold" : "text-muted"}`}>{money(customer.outstandingBalance)}</td>
                  <td className="text-right text-positive">{customer.availableCredit > 0 ? money(customer.availableCredit) : ""}</td>
                  <td className="whitespace-nowrap text-right">
                    <Link className="btn mr-2" to={`/customers/${customer.id}`}><BookOpen size={14} /> Ledger</Link>
                    <button className="btn mr-2" onClick={() => { setEditingId(customer.id); setForm(customer); setMessage(""); }}>Edit</button>
                    {customer.isActive ? (
                      <button className="btn" onClick={async () => { if (!window.confirm(`Deactivate ${customer.name}? They will be hidden from new invoices. You can reactivate them later.`)) return; await api.setCustomerActive(customer.id, false); await load(); }}>Deactivate</button>
                    ) : (
                      <button className="btn" onClick={async () => { await api.setCustomerActive(customer.id, true); await load(); }}>Reactivate</button>
                    )}
                  </td>
                </tr>
              ))}
              {!customers.length ? <tr><td colSpan={7} className="text-center text-muted">No customers yet.</td></tr> : null}
            </tbody>
            {customers.length ? (
              <tfoot><tr className="font-semibold"><td colSpan={4} className="text-right text-muted">Total due</td><td className="text-right">{money(totalDue)}</td><td colSpan={2} /></tr></tfoot>
            ) : null}
          </table>
        </section>
      </div>
    </>
  );
}

function Field({ label, value, onChange, maxLength }: { label: string; value?: string; onChange: (value: string) => void; maxLength?: number }) {
  return (
    <label className="mb-3 block">
      <span className="label">{label}</span>
      <input className="field mt-1" value={value ?? ""} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
