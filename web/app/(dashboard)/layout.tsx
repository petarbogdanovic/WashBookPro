


import { DashboardSidebar } from "@/components/dashboard/DashboardSidebar";
import ThemeScript from "@/components/ThemeScript";
import { DASHBOARD_THEME } from "@/lib/theme-config";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--wb-bg)] text-[var(--wb-fg)] md:flex-row">
      <ThemeScript config={DASHBOARD_THEME} />
      <DashboardSidebar />
      <main className="min-w-0 flex-1 overflow-auto p-4 md:p-6">{children}</main>
    </div>
  );
}
