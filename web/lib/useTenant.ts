import { useEffect, useState } from "react";
import { getTenantBySlug, type TenantInfo } from "./booking-api";

// Public data of the wash. Called once per page, above any component that is
// mounted twice.
export function useTenant(slug: string) {
  const [result, setResult] = useState<{ slug: string; tenant: TenantInfo | null } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let ignore = false;
    getTenantBySlug(slug).then(
      (tenant) => !ignore && setResult({ slug, tenant }),
      () => !ignore && setResult({ slug, tenant: null }),
    );
    return () => {
      ignore = true;
    };
  }, [slug, attempt]);

  const current = result?.slug === slug ? result : null;

  return {
    tenant: current?.tenant ?? null,
    failed: current !== null && current.tenant === null,
    retry: () => {
      setResult(null);
      setAttempt((n) => n + 1);
    },
  };
}
