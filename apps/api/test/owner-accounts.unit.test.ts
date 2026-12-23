import { expect, it } from "vitest";
import { registeredId, registration } from "../src/owner-accounts.js";

it("normalizes owner registrations and scopes domain uniqueness to a workspace", () => {
  const account = registration.parse({ name: "  새   고객 ", domain: " SALES.Example.COM " });
  expect(account).toEqual({ name: "새 고객", domain: "sales.example.com" });
  expect(registeredId("one", account.domain)).not.toEqual(registeredId("two", account.domain));
});

it.each(["localhost", "a..com", "a-.test", "127.0.0.1", "*.test", "a@test.com", "https://test.com", "a".repeat(64) + ".com"])(
  "rejects invalid sender domain %s", domain => {
    expect(registration.safeParse({ name: "Example", domain }).success).toBe(false);
  });
