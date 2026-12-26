import axios, { type AxiosRequestConfig, type InternalAxiosRequestConfig } from "axios";
import { z } from "zod";

export const apiClient = axios.create({
  withCredentials: true,
});

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function getErrorMessage(body: unknown, fallback: string): string {
  if (typeof body === "string" && body) return body;

  if (typeof body === "object" && body !== null && "message" in body) {
    if (typeof body.message === "string") return body.message;
    if (Array.isArray(body.message) && body.message.every((item) => typeof item === "string")) {
      return body.message.join(", ");
    }
  }

  return fallback;
}

type ApiRequestOptions = Omit<AxiosRequestConfig, "url" | "baseURL" | "withCredentials" | "validateStatus">;

type SessionRequestConfig = InternalAxiosRequestConfig & {
  sessionVersion?: number;
  refreshVersion?: number;
  retriedAfterRefresh?: boolean;
};

const confirmationPath = "/auth/email-verifications/confirm";
const sessionChangePaths = new Set([
  "/auth/login",
  "/auth/register",
  confirmationPath,
  "/auth/google/login",
  "/auth/google/register",
  "/auth/logout",
]);

const refreshResponseSchema = z.object({ token: z.string().min(1) });

let sessionVersion = 0;
let refreshVersion = 0;
let refreshInFlight: Promise<string> | undefined;
let lastRefreshError: unknown;
let sessionChangeInProgress = false;
let sessionChangeQueue = Promise.resolve();
let onSessionExpired: (() => Promise<void>) | undefined;

export function setSessionExpiredHandler(handler: (() => Promise<void>) | undefined) {
  onSessionExpired = handler;
}

async function expireSession() {
  sessionVersion++;
  await onSessionExpired?.();
}

function startRefresh(): Promise<string> {
  if (refreshInFlight) return refreshInFlight;

  // The shared request has its own lifetime even if one waiting query is cancelled.
  refreshInFlight = apiRequest<z.infer<typeof refreshResponseSchema>>("/auth/refresh", {
    method: "POST",
  }).then((response) => {
    const { token } = refreshResponseSchema.parse(response);
    lastRefreshError = undefined;
    return token;
  }).catch(async (error: unknown) => {
    lastRefreshError = error;
    if (error instanceof ApiError && error.status === 401) {
      await expireSession();
    }
    throw error;
  }).finally(() => {
    refreshVersion++;
    refreshInFlight = undefined;
  });

  return refreshInFlight;
}

export async function refreshSession(): Promise<string> {
  let pendingChange = sessionChangeQueue;
  await pendingChange;
  while (pendingChange !== sessionChangeQueue) {
    pendingChange = sessionChangeQueue;
    await pendingChange;
  }
  return startRefresh();
}

function runSessionChange<T>(request: () => Promise<T>): Promise<T> {
  // Serialize operations that set or clear authentication cookies with refresh.
  const result = sessionChangeQueue.then(async () => {
    sessionChangeInProgress = true;
    try {
      await refreshInFlight?.catch(() => {});
      const response = await request();
      sessionVersion++;
      lastRefreshError = undefined;
      return response;
    } finally {
      sessionChangeInProgress = false;
    }
  });

  sessionChangeQueue = result.then(() => {}, () => {});
  return result;
}

function assertRequestSession(request: SessionRequestConfig) {
  if (
    request.signal?.aborted ||
    request.sessionVersion !== sessionVersion ||
    (sessionChangeInProgress && request.url !== confirmationPath)
  ) {
    throw new axios.CanceledError("Request cancelled during a session change");
  }
}

function isProtectedRequest(request: SessionRequestConfig): boolean {
  return request.url?.startsWith("/api/") === true || request.url === confirmationPath;
}

apiClient.interceptors.request.use((config: SessionRequestConfig) => {
  config.sessionVersion ??= sessionVersion;
  config.refreshVersion ??= refreshVersion;
  return config;
});

apiClient.interceptors.response.use(
  (response) => {
    const request: SessionRequestConfig = response.config;
    if (isProtectedRequest(request) && request.sessionVersion !== sessionVersion) {
      throw new axios.CanceledError("Request cancelled during a session change");
    }
    return response;
  },
  async (error: unknown) => {
    if (!axios.isAxiosError(error) || !error.config) throw error;

    const request: SessionRequestConfig = error.config;
    const expiredAccessToken = error.response?.status === 401 &&
      getErrorMessage(error.response.data, "") === "Invalid or expired access token";

    if (!isProtectedRequest(request) || !expiredAccessToken) throw error;

    assertRequestSession(request);
    if (request.retriedAfterRefresh) {
      await expireSession();
      throw error;
    }
    request.retriedAfterRefresh = true;

    if (refreshInFlight || request.refreshVersion === refreshVersion) {
      await startRefresh();
    } else if (lastRefreshError !== undefined) {
      throw lastRefreshError;
    }

    // A newer refresh may already have completed while this request's 401 was in flight.
    assertRequestSession(request);
    return apiClient.request(request);
  },
);

export async function apiRequest<T>(path: `/${string}`, options: ApiRequestOptions = {}): Promise<T> {
  // Keep authentication at /auth so the backend's path-scoped cookies reach it.
  const url = path.startsWith("/auth/") ? path : `/api${path}`;

  try {
    const sendRequest = () => apiClient.request<T>({ ...options, url });
    const response = sessionChangePaths.has(path) && options.method?.toUpperCase() === "POST"
      ? await runSessionChange(sendRequest)
      : await sendRequest();
    return response.data === "" ? undefined as T : response.data;
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;

    if (error.response) {
      const { data, status, statusText } = error.response;
      const body = data === "" ? undefined : data;
      throw new ApiError(status, body, getErrorMessage(body, statusText || "Request failed"));
    }

    // Avoid keeping the request configuration (which may contain credentials) in query state.
    throw new Error(error.message);
  }
}
