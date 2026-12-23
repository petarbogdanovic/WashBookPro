import { getAccessToken, logout, tryRefresh } from "./auth";

const API_URL = process.env.NEXT_PUBLIC_API_URL;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    // The parsed error body, for answers that carry more than a message.
    public data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  token?: string;
  signal?: AbortSignal;
  // Finishes even if the page is left.
  keepalive?: boolean;
};

// Stops waiting when the signal fires; the promise itself keeps running. A
// refresh must not be aborted: the rotated token in its answer would be lost.
function unlessAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function apiFetch<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { method = "GET", body, token, signal, keepalive } = options;

  // A file is sent as it is, under its own type; anything else as JSON.
  const file = body instanceof Blob ? body : null;
  const send = (authToken: string | null) =>
    fetch(`${API_URL}${path}`, {
      method,
      headers: {
        "Content-Type": file ? file.type : "application/json",
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: file ?? (body ? JSON.stringify(body) : undefined),
      signal,
      keepalive,
    });

  const sentToken = token ?? (typeof window !== "undefined" ? getAccessToken() : null);
  let response = await send(sentToken);

  // A 401 from the login request means wrong credentials, not an expired session.
  if (response.status === 401 && !token && path !== "/auth/login") {
    // A request that finishes late may find the token already renewed.
    const current = getAccessToken();
    const result = current && current !== sentToken ? "refreshed" : await unlessAborted(tryRefresh(), signal);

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
    let data: Record<string, string> | undefined;
    try {
      data = await response.json();
      message = data?.error ?? data?.message ?? data?.title ?? message;
    } catch {}
    throw new ApiError(response.status, message, data);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}