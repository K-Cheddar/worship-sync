import { render, screen } from "@testing-library/react";
import AuthScreenMain from "./AuthScreenMain";

jest.mock("./HomeToolbarMenu/HomeToolbarMenu", () => () => <button type="button">Menu</button>);

it("keeps authentication content inside the shared safe-area boundary", () => {
  render(<AuthScreenMain><div>Sign in</div></AuthScreenMain>);

  expect(screen.getByRole("main")).toHaveClass("safe-area-auth-screen");
  expect(screen.getByText("Sign in")).toBeInTheDocument();
});
