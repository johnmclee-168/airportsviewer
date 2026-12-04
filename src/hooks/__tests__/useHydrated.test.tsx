import { act, renderHook } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { useHydrated } from "../useHydrated";

function Flag() {
  return <p>{useHydrated() ? "client" : "server"}</p>;
}

describe("useHydrated", () => {
  it("is false on the server", () => {
    expect(renderToString(<Flag />)).toBe("<p>server</p>");
  });

  it("matches the server while hydrating, then turns true", async () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(<Flag />);
    const errors: unknown[] = [];
    await act(async () => {
      hydrateRoot(container, <Flag />, { onRecoverableError: (error) => errors.push(error) });
    });
    expect(errors).toEqual([]);
    expect(container.textContent).toBe("client");
  });

  it("is true straight away for client-only renders", () => {
    expect(renderHook(() => useHydrated()).result.current).toBe(true);
  });
});
