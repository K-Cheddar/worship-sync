import { render, screen } from "@testing-library/react";
import { ServicePlanMicrophoneChip } from "./ServicePlanMicrophoneChip";

describe("ServicePlanMicrophoneChip", () => {
  it("shows the microphone type next to the name and tints from catalog color", () => {
    render(
      <ServicePlanMicrophoneChip
        microphone={{
          id: "mic-orange",
          name: "Orange",
          type: "Handheld",
          color: "#f97316",
        }}
        details={["Jamie"]}
      />,
    );

    const chip = screen.getByLabelText("Orange · Handheld · Jamie");
    expect(chip).toHaveStyle({
      color: "rgb(255, 255, 255)",
    });
    expect(chip.style.borderColor).toBe("rgba(249, 115, 22, 0.45)");
    expect(chip.style.backgroundColor).toBe("rgba(249, 115, 22, 0.14)");
    expect(screen.getByText("Orange")).toBeInTheDocument();
    expect(screen.getByText(/Handheld · Jamie/)).toBeInTheDocument();
    expect(chip).toHaveClass("max-w-full");
    expect(screen.getByText("Orange")).toHaveClass("truncate");
    expect(screen.getByText(/Handheld · Jamie/)).toHaveClass("truncate");
  });

  it("keeps the violet fallback when the microphone has no color", () => {
    render(
      <ServicePlanMicrophoneChip
        microphone={{
          id: "mic-plain",
          name: "Spare",
          type: "Handheld",
          color: "",
        }}
      />,
    );

    const chip = screen.getByLabelText("Spare · Handheld");
    expect(chip).toHaveClass("border-violet-500/30");
    expect(chip).toHaveClass("bg-violet-950/40");
    expect(chip).toHaveClass("text-violet-100");
  });

  it("can wrap read-only allocation names without truncating their visible text", () => {
    render(
      <ServicePlanMicrophoneChip
        microphone={{
          id: "mic-long",
          name: "Microphone Spare",
          type: "Handheld",
          color: "#9333ea",
        }}
        details={["Jordan With an Unusually Long Surname"]}
        allowWrapping
      />,
    );

    const chip = screen.getByLabelText("Microphone Spare · Handheld · Jordan With an Unusually Long Surname");
    expect(chip).toHaveClass("flex-wrap", "overflow-visible", "whitespace-normal");
    expect(screen.getByText("Microphone Spare")).not.toHaveClass("truncate");
    expect(screen.getByText(/Jordan With an Unusually Long Surname/)).not.toHaveClass("truncate");
  });

  it("adds right padding when a remove control is present", () => {
    render(
      <ServicePlanMicrophoneChip
        microphone={{
          id: "mic-gray",
          name: "Gray",
          type: "Headset",
          color: "#9ca3af",
        }}
      >
        <button type="button" aria-label="Remove Gray">
          ×
        </button>
      </ServicePlanMicrophoneChip>,
    );

    expect(screen.getByLabelText("Gray · Headset")).toHaveClass("pr-2");
  });
});
