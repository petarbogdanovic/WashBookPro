import { getAccessToken, logout, tryRefresh } from "./auth";

const API_URL = process.env.NEXT_PUBLIC_API_URL;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  token?: string;
};

export async function apiFetch<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { method = "GET", body, token } = options;

  const send = (authToken: string | null) =>
    fetch(`${API_URL}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

  const sentToken = token ?? (typeof window !== "undefined" ? getAccessToken() : null);
  let response = await send(sentToken);

  // A 401 from the login request means wrong credentials, not an expired session.
  if (response.status === 401 && !token && path !== "/auth/login") {
    // A request that finishes late may find the token already renewed.
    const current = getAccessToken();
    const result = current && current !== sentToken ? "refreshed" : await tryRefresh();

    if (result === "unavailable") {
      throw new ApiError(0, "Nije moguće povezati se sa serverom.");
    }
    if (result === "expired") {
      logout();
      window.location.href = "/login";
      throw new ApiError(401, "Session expired");
    }
    response = await send(getAccessToken());
  }

  if (!response.ok) {
    let message = response.statusText;
    try {
      const data = await response.json();
      message = data.error ?? data.message ?? data.title ?? message;
    } catch {}
    throw new ApiError(response.status, message);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}