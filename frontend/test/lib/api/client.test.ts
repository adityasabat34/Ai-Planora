import MockAdapter from "axios-mock-adapter";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiClient, apiRequest } from "@/lib/api/client";

let mock: MockAdapter;

beforeEach(() => {
  mock = new MockAdapter(apiClient);
});

afterEach(() => mock.restore());

describe("apiRequest", () => {
  it("routes a data request to the API proxy and parses JSON", async () => {
    mock.onGet("/api/users/me").reply(200, '{"id":"user-1"}', { "Content-Type": "application/json" });

    await expect(apiRequest<{ id: string }>("/users/me")).resolves.toEqual({ id: "user-1" });
    expect(mock.history.get[0]).toMatchObject({ url: "/api/users/me", withCredentials: true });
  });

  it("preserves authentication paths for path-scoped cookies and handles empty responses", async () => {
    mock.onPost("/auth/logout").reply(204, "");

    await expect(apiRequest<void>("/auth/logout", { method: "POST" })).resolves.toBeUndefined();
    expect(mock.history.post[0]).toMatchObject({ url: "/auth/logout", withCredentials: true });
  });

  it("preserves NestJS validation errors and their status", async () => {
    mock.onPost("/auth/register").reply(400, { message: ["Invalid email", "Password is too short"] });

    await expect(apiRequest("/auth/register", { method: "POST" })).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      message: "Invalid email, Password is too short",
      body: { message: ["Invalid email", "Password is too short"] },
    });
  });

  it("supports the backend's plain-text response", async () => {
    mock.onGet("/api/").reply(200, "Hello World!");

    await expect(apiRequest<string>("/")).resolves.toBe("Hello World!");
  });

  it("reports a network failure without retaining the Axios request config", async () => {
    mock.onPost("/auth/login").networkError();

    const error = await apiRequest("/auth/login", {
      method: "POST",
      data: { email: "adi@example.com", password: "example-password" },
    }).catch((error: unknown) => error);

    expect(error).toMatchObject({ message: "Network Error" });
    expect(error).not.toHaveProperty("config");
  });
});
