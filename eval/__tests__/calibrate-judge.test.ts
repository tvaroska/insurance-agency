import { describe, expect, test } from "bun:test";
import { computeGwetsAc2, computeKrippendorffAlpha } from "../calibration/calibrate-judge";

describe("judge calibration agreement metrics (S1-SC-11 / S1-TS-15)", () => {
  test("computeGwetsAc2 returns 0.0000 on a uniform 4x4 quadratic chance grid", () => {
    const uniformGrid: number[][] = [];
    for (let r1 = 0; r1 < 4; r1++) {
      for (let r2 = 0; r2 < 4; r2++) {
        uniformGrid.push([r1, r2]);
      }
    }
    expect(computeGwetsAc2(uniformGrid, [0, 1, 2, 3], "quadratic")).toBe(0);
    expect(computeGwetsAc2(uniformGrid, [0, 1, 2, 3], "nominal")).toBe(0);
  });

  test("computeGwetsAc2 returns 1.0000 on perfect agreement (binary and ordinal_4)", () => {
    expect(
      computeGwetsAc2([[0, 0], [1, 1], [1, 1], [0, 0]], [0, 1], "quadratic"),
    ).toBe(1);
    expect(
      computeGwetsAc2([[0, 0], [1, 1], [2, 2], [3, 3]], [0, 1, 2, 3], "quadratic"),
    ).toBe(1);
  });

  test("computeKrippendorffAlpha ignores ratings outside the declared scale", () => {
    const matrix = [
      [0, 0, 99],
      [1, 1, null],
      [0, 0, undefined],
      [1, 1, 99],
    ];
    expect(computeKrippendorffAlpha(matrix, [0, 1], "quadratic")).toBe(1);
  });
});
