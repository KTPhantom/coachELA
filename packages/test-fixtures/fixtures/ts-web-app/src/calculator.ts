export interface CalculationResult {
  operation: "add" | "subtract" | "multiply" | "divide";
  a: number;
  b: number;
  result: number;
}

export class Calculator {
  add(a: number, b: number): CalculationResult {
    return { operation: "add", a, b, result: a + b };
  }

  subtract(a: number, b: number): CalculationResult {
    return { operation: "subtract", a, b, result: a - b };
  }

  multiply(a: number, b: number): CalculationResult {
    return { operation: "multiply", a, b, result: a * b };
  }

  divide(a: number, b: number): CalculationResult {
    if (b === 0) {
      throw new Error("Division by zero invariant violated");
    }
    return { operation: "divide", a, b, result: a / b };
  }
}
