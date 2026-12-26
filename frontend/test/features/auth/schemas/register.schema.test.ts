import { describe, expect, it } from "vitest";
import { registerSchema } from "@/features/auth/schemas/register.schema";

const input = {
  fullName: "Test User",
  email: "adi@example.com",
  password: "example-password",
  code: "012345",
};

describe("registerSchema", () => {
  it("normalizes the name and email while preserving the password and code", () => {
    expect(registerSchema.parse({
      ...input,
      fullName: "  Test User  ",
      email: "  ADI@EXAMPLE.COM ",
      password: "  password  ",
    })).toEqual({ ...input, password: "  password  " });
  });

  it("requires a valid name, email, password, and code and rejects unexpected fields", () => {
    expect(registerSchema.safeParse({ ...input, fullName: "   " }).success).toBe(false);
    expect(registerSchema.safeParse({ ...input, fullName: "a".repeat(101) }).success).toBe(false);
    expect(registerSchema.safeParse({ ...input, email: "invalid" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...input, password: "short" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...input, password: "a".repeat(51) }).success).toBe(false);
    expect(registerSchema.safeParse({ ...input, code: "12345" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...input, code: 123456 }).success).toBe(false);
    expect(registerSchema.safeParse({ ...input, username: "test" }).success).toBe(false);
  });

  it("matches the backend's character limits for Unicode input", () => {
    expect(registerSchema.safeParse({ ...input, fullName: "😀".repeat(100) }).success).toBe(true);
    expect(registerSchema.safeParse({ ...input, password: "😀".repeat(6) }).success).toBe(false);
    expect(registerSchema.safeParse({ ...input, password: "😀".repeat(7) }).success).toBe(true);
    expect(registerSchema.safeParse({ ...input, password: "☀️".repeat(6) }).success).toBe(false);
  });

  it("enforces the backend's 72 UTF-8 byte limit as well as the 50-character maximum", () => {
    expect(registerSchema.safeParse({ ...input, password: "a".repeat(50) }).success).toBe(true);
    expect(registerSchema.safeParse({ ...input, password: "é".repeat(36) }).success).toBe(true);
    expect(registerSchema.safeParse({ ...input, password: "é".repeat(37) }).success).toBe(false);
  });
});
