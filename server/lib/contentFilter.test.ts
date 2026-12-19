import { describe, expect, test } from "bun:test";
import { checkForbiddenContent } from "./contentFilter";

describe("checkForbiddenContent", () => {
  test("asking for it is still caught", () => {
    for (const t of ["wanna sext", "sexting?", "cyber?", "sext me", "lets erp", "wanna cybersex"]) {
      expect(checkForbiddenContent(t)).not.toBeNull();
    }
  });

  test("longer words that start the same way are not", () => {
    for (const t of [
      "did u see that news story about sextortion scams targeting teens",
      "we had a talk about cyberbullying in class",
      "i want to study cybersecurity",
      "sextortion is a crime, report it",
    ]) {
      expect(checkForbiddenContent(t)).toBeNull();
    }
  });
});
