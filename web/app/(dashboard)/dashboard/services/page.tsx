"use client";

import { useEffect, useState } from "react";
import { getAccessToken } from "@/lib/auth";
import {
  getServices,
  createService,
  toggleService,
  deactivateService,
} from "@/lib/dashboard-api";
import { LoadError } from "@/components/dashboard/LoadError";
import { Plus, Pencil, PowerOff, Power } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ComboboxInput } from "@/components/ui/combobox-input";

type Service = {
  id: string;
  name: string;
  vehicleCategory: string;
  serviceType: string;
  durationMinutes: number;
  priceRsd: number;
  isActive: boolean;
};

// const VEHICLE_CATEGORIES = ["Car", "SUV", "Van"];
// const SERVICE_TYPES = ["Basic", "Deep"];

const categoryLabel: Record<string, string> = {
  Car: "Automobil",
  SUV: "SUV",
  Van: "Kombi",
};

const typeLabel: Record<string, string> = {
  Basic: "Obično pranje",
  Deep: "Dubinsko pranje",
};

// A value typed by hand has no translation and is shown as it is.
const categoryName = (value: string) => categoryLabel[value] ?? (value || "Ostalo");
const typeName = (value: string) => typeLabel[value] ?? (value || "Ostalo");

const primary = "bg-[var(--wb-accent)] text-[var(--wb-on-accent)] hover:bg-[var(--wb-accent)]/90";


export default function ServicesPage() {
  const [services, setServices] = useState<Service[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState({
    name: "",
    vehicleCategory: "Car",
    serviceType: "Basic",
    durationMinutes: "",
    priceRsd: "",
  });
  const [saving, setSaving] = useState(false);

  function load() {
    return getServices()
      .then(
        (data) => {
          setServices(data);
          setLoadFailed(false);
        },
        () => setLoadFailed(true),
      )
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

async function handleCreate() {
  setSaving(true);
  try {
    await createService({
      name: form.name,
      vehicleCategory: form.vehicleCategory,
      serviceType: form.serviceType,
      durationMinutes: Number(form.durationMinutes),
      priceRsd: Number(form.priceRsd),
    });
    setDialogOpen(false);
    setForm({ name: "", vehicleCategory: "", serviceType: "", durationMinutes: "", priceRsd: "" });
    await load();
  } catch (err) {
    console.error("Greška pri kreiranju usluge:", err);
    alert("Greška pri čuvanju. Pogledaj konzolu.");
  } finally {
    setSaving(false);
  }
}

  function retry() {
    setLoading(true);
    load();
  }

  async function handleToggle(service: Service) {
    // const token = getAccessToken();
    // if (!token) return;
    await toggleService(service.id, !service.isActive);
    await load();
  }
  const existingCategories = [...new Set(services.map((s) => s.vehicleCategory))];
  // The known codes are always offered: otherwise a Serbian name typed before the
  // first such service exists would be saved as a new value.
  const categoryOptions = [...new Set([...Object.keys(categoryLabel), ...existingCategories])];
  const typeOptions = [...new Set([...Object.keys(typeLabel), ...services.map((s) => s.serviceType)])];

  // Grupiši po kategoriji
  const grouped = existingCategories.map((cat) => ({
    category: cat,
    services: services.filter((s) => s.vehicleCategory === cat),
  }));


  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-xl font-semibold text-[var(--wb-fg)]">Usluge</h1>
        {!loading && !loadFailed && (
          <Button className={primary} onClick={() => setDialogOpen(true)}>
            <Plus className="mr-2 h-4 w-4" />
            Nova usluga
          </Button>
        )}
      </div>

      {loading ? (
        <p className="text-sm text-[var(--wb-muted)]">Učitavanje...</p>
      ) : loadFailed ? (
        <LoadError message="Greška pri učitavanju usluga. Pokušajte ponovo." onRetry={retry} />
      ) : services.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[var(--wb-border-strong)] p-6 text-center text-sm text-[var(--wb-muted)]">
          Još nema usluga. Dodajte prvu preko dugmeta „Nova usluga“ da bi mušterije mogle da zakažu termin.
        </p>
      ) : (
        <div className="space-y-6">
          {grouped.map(({ category, services: catServices }) => (
            <div key={category}>
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wider text-[var(--wb-muted)]">
                {categoryName(category)}
              </h2>
              <div className="overflow-hidden rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)]">
                <table className="w-full text-sm max-lg:block">
                  <thead className="border-b border-[var(--wb-border)] bg-[var(--wb-bg)] max-lg:hidden">
                    <tr>
                      <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Naziv</th>
                      <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Tip</th>
                      <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Trajanje</th>
                      <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Cena</th>
                      <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Status</th>
                      <th className="px-4 py-3" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--wb-border)] max-lg:block">
                    {catServices.length === 0 ? (
                      <tr className="max-lg:block">
                        <td colSpan={6} className="max-lg:block px-4 py-4 text-center text-[var(--wb-muted)]">
                          Nema usluga
                        </td>
                      </tr>
                    ) : (
                      catServices.map((s) => (
                        <tr
                          key={s.id}
                          className={`max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:items-center max-lg:gap-x-3 max-lg:gap-y-1 max-lg:p-4 max-lg:wrap-break-word ${
                            s.isActive ? "text-[var(--wb-fg)]" : "text-[var(--wb-muted)]"
                          }`}
                        >
                          <td className="px-4 py-3 font-medium max-lg:col-start-1 max-lg:row-start-1 max-lg:p-0">{s.name}</td>
                          <td className="px-4 py-3 max-lg:col-start-1 max-lg:row-start-2 max-lg:p-0">{typeName(s.serviceType)}</td>
                          <td className="px-4 py-3 max-lg:col-start-1 max-lg:row-start-3 max-lg:p-0">{s.durationMinutes} min</td>
                          <td className="px-4 py-3 max-lg:col-start-2 max-lg:row-start-2 max-lg:justify-self-end max-lg:p-0">{s.priceRsd.toLocaleString("sr-RS")} RSD</td>
                          <td className="px-4 py-3 max-lg:col-start-2 max-lg:row-start-1 max-lg:justify-self-end max-lg:p-0">
                            <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                              s.isActive
                                ? "bg-[var(--wb-success)]/5 text-[var(--wb-success)]"
                                : "bg-[var(--wb-surface-muted)] text-[var(--wb-muted)]"
                            }`}>
                              {s.isActive ? "Aktivna" : "Neaktivna"}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right max-lg:col-start-2 max-lg:row-start-3 max-lg:p-0">
                            <button
                              onClick={() => handleToggle(s)}
                              className="rounded p-1 text-[var(--wb-muted)] hover:text-[var(--wb-fg)]"
                              title={s.isActive ? "Deaktiviraj" : "Aktiviraj"}
                            >
                              {s.isActive ? (
                                <PowerOff className="h-4 w-4" />
                              ) : (
                                <Power className="h-4 w-4" />
                              )}
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Dialog — nova usluga */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nova usluga</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div>
              <Label>Naziv</Label>
              <Input
                className="placeholder:text-[var(--wb-muted)]"
                value={form.name}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, name: e.target.value })}
                placeholder="npr. Automobil — obično pranje"
              />
            </div>
            <div>
                <Label>Kategorija</Label>
                <ComboboxInput
                    value={form.vehicleCategory}
                    onChange={(v) => setForm({ ...form, vehicleCategory: v })}
                    options={categoryOptions}
                    getLabel={categoryName}
                    placeholder="Izaberi kategoriju..."
                />
            </div>
            <div>
                <Label>Tip usluge</Label>
                <ComboboxInput
                    value={form.serviceType}
                    onChange={(v) => setForm({ ...form, serviceType: v })}
                    options={typeOptions}
                    getLabel={typeName}
                    placeholder="Izaberi tip usluge..."
                />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Trajanje (min)</Label>
                <Input
                  className="placeholder:text-[var(--wb-muted)]"
                  type="number"
                  value={form.durationMinutes}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, durationMinutes: e.target.value })}
                  placeholder="30"
                />
              </div>
              <div>
                <Label>Cena (RSD)</Label>
                <Input
                  className="placeholder:text-[var(--wb-muted)]"
                  type="number"
                  value={form.priceRsd}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, priceRsd: e.target.value })}
                  placeholder="800"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setDialogOpen(false)}>
                Otkaži
              </Button>
              <Button className={primary} onClick={handleCreate} disabled={saving}>
                {saving ? "Čuvanje..." : "Sačuvaj"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}