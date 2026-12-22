import { apiFetch } from "@/lib/api";

const ACCESS_TOKEN_KEY = "washbook_access_token";
const REFRESH_TOKEN_KEY = "washbook_refresh_token";
// Same lifetime as the backend refresh token (7 days, sliding).
const AUTHED_COOKIE_MAX_AGE = 7 * 24 * 60 * 60;

// ── Token storage ──────────────────────────────────────────────

export function getAccessToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function saveTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
  localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
}

// The cookie only tells the server (proxy.ts, terminal page) that a session exists.
export function setAuthedCookie(): void {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `washbook_authed=1; path=/; max-age=${AUTHED_COOKIE_MAX_AGE}; SameSite=Strict${secure}`;
}

// ── JWT decode ─────────────────────────────────────────────────

type JwtPayload = {
  sub: string;
  tenant_id: string;
  "http://schemas.microsoft.com/ws/2008/06/identity/claims/role": string;
  exp: number;
};

export function decodeToken(token: string): JwtPayload | null {
  try {
    const payload = JSON.parse(atob(token.split(".")[1]));
    return payload as JwtPayload;
  } catch {
    return null;
  }
}

export function isTokenExpired(token: string): boolean {
  const payload = decodeToken(token);
  if (!payload) return true;
  return payload.exp * 1000 < Date.now();
}

// ── Login / logout ─────────────────────────────────────────────

type LoginRequest = {
  email: string;
  password: string;
};

type LoginResponse = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  tenantSlug: string;
};

export async function login(credentials: LoginRequest): Promise<void> {
  const data = await apiFetch<LoginResponse>("/auth/login", {
    method: "POST",
    body: credentials,
  });
  saveTokens(data.accessToken, data.refreshToken);
  if (data.tenantSlug) saveTenantSlug(data.tenantSlug);
}

export function logout(): void {
  clearTokens();
  document.cookie = "washbook_authed=; path=/; max-age=0";
}

// ── Helpers ───────────────────────────────────────────────────

export function getRole(): string | null {
  const token = getAccessToken();
  if (!token) return null;
  const payload = decodeToken(token);
  return (payload as any)?.["http://schemas.microsoft.com/ws/2008/06/identity/claims/role"] ?? null;
}

export function getTenantSlug(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("washbook_tenant_slug");
}

export function saveTenantSlug(slug: string): void {
  localStorage.setItem("washbook_tenant_slug", slug);
}
// TODO: Multi-tenant user support — dokumentovati u novom ADR kada zatreba
// TODO: Super Admin impersonation — dokumentovati u novom ADR kada zatreba

// ── Refresh ───────────────────────────────────────────────────

// "expired": the session is over (401 from /auth/refresh, or nothing to refresh).
// "unavailable": offline or server error; the session may still be valid.
export type RefreshResult = "refreshed" | "expired" | "unavailable";

let refreshInFlight: Promise<RefreshResult> | null = null;

// The backend rotates the refresh token on every use, so concurrent callers
// share one request.
export function tryRefresh(): Promise<RefreshResult> {
  refreshInFlight ??= refreshAcrossTabs().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function refreshAcrossTabs(): Promise<RefreshResult> {
  const staleToken = getRefreshToken();
  if (!staleToken) return "expired";

  // Web Locks exist only in secure contexts (https, localhost).
  if (!navigator.locks) return requestRefresh(staleToken);
  return navigator.locks.request("washbook_refresh", () => requestRefresh(staleToken));
}

async function requestRefresh(refreshToken: string): Promise<RefreshResult> {
  // Another tab may have rotated the token, or logged out, in the meantime.
  const changedElsewhere = (): RefreshResult | null => {
    const current = getRefreshToken();
    if (current === refreshToken) return null;
    return current ? "refreshed" : "expired";
  };

  const before = changedElsewhere();
  if (before) return before;

  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
    });

    if (res.status === 401) {
      // Without Web Locks the tab that won the race may not have stored its tokens yet.
      if (!navigator.locks && !changedElsewhere()) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      return changedElsewhere() ?? "expired";
    }
    if (!res.ok) return "unavailable";

    const data = await res.json();
    // A logout or another sign-in while we waited makes this response obsolete.
    const obsolete = changedElsewhere();
    if (obsolete) return obsolete;
    saveTokens(data.accessToken, data.refreshToken);
    setAuthedCookie();
    return "refreshed";
  } catch {
    return "unavailable";
  }
}