import { expect, test } from "vitest";
import { passwordResetLink } from "../../../src/modules/identity/local-mail";
test("password reset links carry the token in the fragment, never in the path or query", () => {
  const link = new URL(passwordResetLink("http://127.0.0.1:3000", "AbC123"));
  expect(link.pathname).toBe("/reset-password"); expect(link.search).toBe(""); expect(link.hash).toBe("#token=AbC123");
});
