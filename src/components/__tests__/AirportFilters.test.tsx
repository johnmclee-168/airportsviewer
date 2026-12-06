import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AirportFilters, REGIONS } from "../AirportFilters";
import { NO_FILTERS } from "@/context/AirportsProvider";

describe("AirportFilters", () => {
  it("shows the type chips with All selected, and every region", () => {
    render(<AirportFilters value={NO_FILTERS} onChange={jest.fn()} />);
    expect(screen.getByRole("group", { name: "Airport type" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "All" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "International" })).not.toBeChecked();
    const region = screen.getByRole("combobox", { name: "Region" });
    expect(region).toHaveValue("");
    expect(screen.getAllByRole("option")).toHaveLength(REGIONS.length + 1);
  });

  it("reports a type change, keeping the region", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    render(<AirportFilters value={{ type: null, region: "AU" }} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Domestic" }));
    expect(onChange).toHaveBeenCalledWith({ type: "domestic", region: "AU" });
  });

  it("reports a region change and clearing it, keeping the type", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    const { rerender } = render(
      <AirportFilters value={{ type: "regional", region: null }} onChange={onChange} />,
    );
    expect(screen.getByRole("radio", { name: "Regional" })).toBeChecked();
    await user.selectOptions(screen.getByRole("combobox", { name: "Region" }), "Asia");
    expect(onChange).toHaveBeenLastCalledWith({ type: "regional", region: "AS" });

    rerender(<AirportFilters value={{ type: "regional", region: "AS" }} onChange={onChange} />);
    await user.selectOptions(screen.getByRole("combobox", { name: "Region" }), "All regions");
    expect(onChange).toHaveBeenLastCalledWith({ type: "regional", region: null });
  });

  it("can go back to all types", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    render(<AirportFilters value={{ type: "international", region: null }} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "All" }));
    expect(onChange).toHaveBeenCalledWith({ type: null, region: null });
  });
});
