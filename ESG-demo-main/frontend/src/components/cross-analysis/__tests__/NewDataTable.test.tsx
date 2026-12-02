import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  compactPaginationItems,
  NewDataTable,
} from "../NewDataTable";

vi.mock("@/i18n/useT", () => ({
  useT: () => ({
    t: (key: string) => key,
  }),
}));

describe("NewDataTable pagination", () => {
  it("keeps the pagination control bounded for large result sets", () => {
    expect(compactPaginationItems(1, 200)).toEqual([
      1,
      2,
      3,
      4,
      5,
      "ellipsis-end",
      200,
    ]);
    expect(compactPaginationItems(100, 200)).toEqual([
      1,
      "ellipsis-start",
      99,
      100,
      101,
      "ellipsis-end",
      200,
    ]);
    expect(compactPaginationItems(200, 200)).toEqual([
      1,
      "ellipsis-start",
      196,
      197,
      198,
      199,
      200,
    ]);
  });

  it("renders only the compact page window and can navigate to the last page", () => {
    const data = Array.from({ length: 2_400 }, (_, index) => ({
      id: index + 1,
      report: `Report ${index + 1}`,
      metric: `Metric ${index + 1}`,
      detail: `Detail ${index + 1}`,
      year: 2024,
      value: String(index + 1),
      unit: "%",
    }));

    render(<NewDataTable data={data} />);

    expect(screen.getAllByRole("button", { name: /^Page \d+$/ })).toHaveLength(6);
    expect(screen.queryByText("Report 2400")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Page 200" }));

    expect(screen.getByText("Report 2400")).toBeVisible();
    expect(screen.getAllByRole("button", { name: /^Page \d+$/ })).toHaveLength(6);
  });
});
