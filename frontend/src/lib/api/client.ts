import axios, { type AxiosRequestConfig } from "axios";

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

export async function apiRequest<T>(path: `/${string}`, options: ApiRequestOptions = {}): Promise<T> {
  // Keep authentication at /auth so the backend's path-scoped cookies reach it.
  const url = path.startsWith("/auth/") ? path : `/api${path}`;

  try {
    const response = await apiClient.request<T>({ ...options, url });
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
