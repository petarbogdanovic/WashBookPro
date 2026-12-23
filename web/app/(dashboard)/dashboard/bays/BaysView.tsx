"use client";

import { useEffect, useState } from "react";
import { getDashboardBays, createBay, updateBay, deleteBay, type BayItem } from "@/lib/dashboard-api";
import { Pencil, Trash2, Plus, Check, X } from "lucide-react";
import { LoadError } from "@/components/dashboard/LoadError";

export function BaysView() {
  const [bays, setBays] = useState<BayItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");

  useEffect(() => {
    let ignore = false;
    getDashboardBays().then(
      (data) => {
        if (ignore) return;
        setBays(data);
        setLoading(false);
      },
      () => {
        if (ignore) return;
        setLoadFailed(true);
        setLoading(false);
      },
    );
    return () => {
      ignore = true;
    };
  }, [attempt]);

  function retry() {
    setLoadFailed(false);
    setLoading(true);
    setAttempt((n) => n + 1);
  }

  async function handleAdd() {
    if (!newName.trim()) return;
    setAdding(true);
    try {
      const bay = await createBay(newName.trim());
      setBays((prev) => [...prev, bay]);
      setNewName("");
    } catch {
      setError("Greška pri kreiranju boksa.");
    } finally {
      setAdding(false);
    }
  }

  async function handleToggleActive(bay: BayItem) {
    try {
      const updated = await updateBay(bay.id, { isActive: !bay.isActive });
      setBays((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    } catch {
      setError("Greška pri ažuriranju boksa.");
    }
  }

  async function handleRename(id: string) {
    if (!editingName.trim()) return;
    try {
      const updated = await updateBay(id, { name: editingName.trim() });
      setBays((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
      setEditingId(null);
    } catch {
      setError("Greška pri preimenovanju boksa.");
    }
  }

  async function handleDelete(id: string) {
    try {
      await deleteBay(id);
      setBays((prev) => prev.filter((b) => b.id !== id));
    } catch {
      setError("Greška pri brisanju boksa.");
    }
  }

  if (loading) return <div className="text-sm text-[var(--wb-muted)]">Učitavanje...</div>;

  if (loadFailed) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-[var(--wb-fg)]">Boksovi</h1>
        <LoadError message="Greška pri učitavanju boksova. Pokušajte ponovo." onRetry={retry} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-[var(--wb-fg)]">Boksovi</h1>
      </div>

      {bays.length === 0 && (
        <p className="text-sm text-[var(--wb-muted)]">
          Još nema boksova. Upišite naziv i pritisnite „Dodaj“ da bi mušterije mogle da zakažu termin.
        </p>
      )}

      {error && (
        <div className="rounded-lg bg-[var(--wb-danger)]/5 px-4 py-3 text-sm text-[var(--wb-danger)]">
          {error}
        </div>
      )}

      {/* Tabela */}
      <div className="overflow-hidden rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)]">
        <table className="w-full text-sm">
          <thead className="border-b border-[var(--wb-border)] bg-[var(--wb-bg)]">
            <tr>
              <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Naziv</th>
              <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Status</th>
              <th className="px-4 py-3 text-right font-medium text-[var(--wb-muted)]">Akcije</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--wb-border)]">
            {bays.map((bay) => (
              <tr key={bay.id} className="hover:bg-[var(--wb-bg)]">
                <td className="px-4 py-3">
                  {editingId === bay.id ? (
                    <input
                      value={editingName}
                      onChange={(e) => setEditingName(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleRename(bay.id)}
                      className="rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2 py-1 text-sm text-[var(--wb-fg)] outline-none placeholder:text-[var(--wb-muted)] focus:border-[var(--wb-accent)]"
                      autoFocus
                    />
                  ) : (
                    <span className="font-medium text-[var(--wb-fg)]">{bay.name}</span>
                  )}
                </td>
                <td className="px-4 py-3">
                  <button
                    onClick={() => handleToggleActive(bay)}
                    className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium transition-colors ${
                      bay.isActive
                        ? "bg-[var(--wb-success)]/5 text-[var(--wb-success)] hover:bg-[var(--wb-success)]/10"
                        : "bg-[var(--wb-surface-muted)] text-[var(--wb-muted)] hover:bg-[var(--wb-border)]"
                    }`}
                  >
                    {bay.isActive ? "Aktivan" : "Neaktivan"}
                  </button>
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center justify-end gap-2">
                    {editingId === bay.id ? (
                      <>
                        <button
                          onClick={() => handleRename(bay.id)}
                          className="rounded p-1 text-[var(--wb-success)] hover:bg-[var(--wb-success)]/10"
                        >
                          <Check className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => setEditingId(null)}
                          className="rounded p-1 text-[var(--wb-muted)] hover:bg-[var(--wb-surface-muted)]"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => { setEditingId(bay.id); setEditingName(bay.name); }}
                          className="rounded p-1 text-[var(--wb-muted)] hover:bg-[var(--wb-surface-muted)] hover:text-[var(--wb-fg)]"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => handleDelete(bay.id)}
                          className="rounded p-1 text-[var(--wb-muted)] hover:bg-[var(--wb-danger)]/10 hover:text-[var(--wb-danger)]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}

            {/* Red za dodavanje */}
            <tr className="bg-[var(--wb-bg)]">
              <td className="px-4 py-3" colSpan={2}>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAdd()}
                  placeholder="Naziv novog boksa..."
                  className="w-full rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2 py-1 text-sm text-[var(--wb-fg)] outline-none placeholder:text-[var(--wb-muted)] focus:border-[var(--wb-accent)]"
                />
              </td>
              <td className="px-4 py-3 text-right">
                <button
                  onClick={handleAdd}
                  disabled={adding || !newName.trim()}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--wb-accent)] px-3 py-1.5 text-xs font-medium text-[var(--wb-on-accent)] hover:bg-[var(--wb-accent)]/90 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {adding ? "Dodavanje..." : "Dodaj"}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}