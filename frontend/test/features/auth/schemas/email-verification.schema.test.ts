import { describe, expect, it } from "vitest";
import {
  confirmEmailVerificationSchema,
  requestEmailVerificationSchema,
} from "@/features/auth/schemas/email-verification.schema";

describe("email verification schemas", () => {
  it("normalizes the email and rejects extra fields", () => {
    expect(requestEmailVerificationSchema.parse({ email: "  ADI@EXAMPLE.COM " })).toEqual({
      email: "adi@example.com",
    });
    expect(requestEmailVerificationSchema.safeParse({ email: "adi@example.com", code: "012345" }).success).toBe(false);
  });

  it("preserves leading zeros and rejects codes that are not six digits", () => {
    expect(confirmEmailVerificationSchema.parse({ code: "012345" })).toEqual({ code: "012345" });
    expect(confirmEmailVerificationSchema.safeParse({ code: "1234567" }).success).toBe(false);
    expect(confirmEmailVerificationSchema.safeParse({ code: "12345a" }).success).toBe(false);
    expect(confirmEmailVerificationSchema.safeParse({ code: 123456 }).success).toBe(false);
  });
});
