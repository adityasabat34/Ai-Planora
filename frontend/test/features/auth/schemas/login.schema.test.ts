import { describe, expect, it } from "vitest";
import { loginSchema } from "@/features/auth/schemas/login.schema";

describe("loginSchema", () => {
  it("normalizes email without changing the password", () => {
    expect(loginSchema.parse({ email: "  ADI@example.com  ", password: "  password  " })).toEqual({
      email: "adi@example.com",
      password: "  password  ",
    });
  });

  it("accepts existing passwords below the registration minimum", () => {
    expect(loginSchema.safeParse({ email: "adi@example.com", password: "x" }).success).toBe(true);
  });

  it("rejects invalid emails, empty passwords, and extra fields", () => {
    expect(loginSchema.safeParse({ email: "invalid", password: "secret" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "adi@example.com", password: "" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "adi@example.com", password: "secret", admin: true }).success).toBe(false);
  });

  it("checks the backend's UTF-8 password byte limit", () => {
    expect(loginSchema.safeParse({ email: "adi@example.com", password: "é".repeat(36) }).success).toBe(true);
    expect(loginSchema.safeParse({ email: "adi@example.com", password: "é".repeat(37) }).success).toBe(false);
  });
});
