import { describe, it, expect } from "vitest";
import { Calculator } from "./calculator.js";

describe("Calculator", () => {
  const calc = new Calculator();

  it("should add numbers correctly", () => {
    expect(calc.add(2, 3).result).toBe(5);
  });

  it("should throw error on division by zero", () => {
    expect(() => calc.divide(10, 0)).toThrow("Division by zero invariant violated");
  });
});
