import { describe, expect, it } from "vitest";
import { returnPath } from "../app/login/return-path";

describe("page opened after login", () => {
  it.each(["/projects/engagement-1", "/quotes?project=a%2Fb&from=1", "/"])("returns to %s", path => {
    expect(returnPath(path)).toBe(path);
  });

  it.each([
    undefined, ["/projects/1", "/projects/2"], "", "projects/1", "https://other.example/", "//other.example", "/\\other.example", "/\t/other.example",
    "/.//other.example", "/x/..//other.example", "javascript:alert(1)", "/login", "/login/enroll", "/api/self-entry/logout",
    "/%6cogin", "/%6Cogin/enroll", "/%61pi/self-entry", "/login%2Fenroll", "/%2Fother.example", "/%5Cother.example", "/projects/%", `/${"a".repeat(2000)}`,
  ])("falls back to the project list for %j", value => {
    expect(returnPath(value)).toBe("/projects");
  });
});
