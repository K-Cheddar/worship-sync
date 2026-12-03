import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import type { RefObject } from "react";
import type { TeamScheduleShadowAssignment } from "../../../api/authTypes";
import ScheduleShadowChip from "./ScheduleShadowChip";
import { CurrentMemberIdentityProvider } from "../components/CurrentUserMemberIndicator";
import {
  ScheduleAssignmentContext,
  type ScheduleAssignmentHandlers,
} from "./ScheduleAssignmentContext";

const shadow: TeamScheduleShadowAssignment = { memberId: "m2", kind: "shadow" };

const baseProps = {
  occurrenceId: "o1",
  cellKey: "p1::0",
  positionId: "p1",
  shadow,
  memberName: "Josh",
  canEdit: true,
};

const renderChip = (
  props: Partial<typeof baseProps> & { memberId?: string } = {},
  selfMemberId: string | null = null,
) => {
  const commitShadowAssignment = jest.fn();
  const handlersRef = createRef<ScheduleAssignmentHandlers>() as RefObject<
    ScheduleAssignmentHandlers
  >;
  handlersRef.current = {
    commitShadowAssignment,
  } as unknown as ScheduleAssignmentHandlers;
  render(
    <CurrentMemberIdentityProvider memberId={selfMemberId}>
      <ScheduleAssignmentContext.Provider value={handlersRef}>
        <ScheduleShadowChip {...baseProps} {...props} />
      </ScheduleAssignmentContext.Provider>
    </CurrentMemberIdentityProvider>,
  );
  return { commitShadowAssignment };
};

const renderChipList = (
  chips: Array<Partial<typeof baseProps> & { memberId?: string }>,
  selfMemberId: string | null = null,
) => {
  const commitShadowAssignment = jest.fn();
  const handlersRef = createRef<ScheduleAssignmentHandlers>() as RefObject<
    ScheduleAssignmentHandlers
  >;
  handlersRef.current = {
    commitShadowAssignment,
  } as unknown as ScheduleAssignmentHandlers;
  render(
    <CurrentMemberIdentityProvider memberId={selfMemberId}>
      <ScheduleAssignmentContext.Provider value={handlersRef}>
        <div className="flex flex-col gap-1" style={{ width: 72 }}>
          {chips.map((chip, index) => (
            <ScheduleShadowChip
              key={`${chip.shadow?.kind || "shadow"}-${index}`}
              {...baseProps}
              {...chip}
            />
          ))}
        </div>
      </ScheduleAssignmentContext.Provider>
    </CurrentMemberIdentityProvider>,
  );
  return { commitShadowAssignment };
};

describe("ScheduleShadowChip", () => {
  it.each([
    {
      kind: "shadow" as const,
      kindLabel: "Shadow",
      memberName: "Josh",
    },
    {
      kind: "reverse_shadow" as const,
      kindLabel: "Reverse shadow",
      memberName: "Alexandra Montgomery-Smith",
    },
  ])("shows $memberName before the secondary $kindLabel label", ({
    kind,
    kindLabel,
    memberName,
  }) => {
    renderChip({
      memberName,
      shadow: { memberId: "m2", kind },
    });
    const chip = screen.getByTitle(`${kindLabel}: ${memberName}`);

    expect(chip).toHaveTextContent(new RegExp(`^${memberName}${kindLabel}$`));
    expect(screen.getByText(memberName)).toHaveClass("truncate");
    expect(screen.getByText(kindLabel)).toHaveClass("truncate");
    expect(chip).toHaveClass("border-amber-300/35", "bg-amber-400/10");
  });

  it("marks the matching roster member in shadow text and its accessible remove action", () => {
    renderChip({ memberId: "m2" }, "m2");
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove Shadow: Josh, You" })).toBeInTheDocument();
  });

  it("uses the reverse-shadow label for reverse shadows", () => {
    renderChip({ shadow: { memberId: "m2", kind: "reverse_shadow" } });
    expect(screen.getByText("Reverse shadow")).toBeInTheDocument();
    expect(screen.getByText("Josh")).toBeInTheDocument();
  });

  it("removes the shadow through commitShadowAssignment when the × is clicked", () => {
    const { commitShadowAssignment } = renderChip();
    fireEvent.click(screen.getByRole("button", { name: "Remove Shadow: Josh" }));
    expect(commitShadowAssignment).toHaveBeenCalledTimes(1);
    expect(commitShadowAssignment).toHaveBeenCalledWith({
      serviceId: "o1",
      cellKey: "p1::0",
      basePositionId: "p1",
      memberId: "m2",
      shadowKind: "shadow",
      action: "remove",
    });
  });

  it("hides the remove control when editing is disabled", () => {
    renderChip({ canEdit: false });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("Shadow")).toBeInTheDocument();
    expect(screen.getByText("Josh")).toBeInTheDocument();
  });

  it("keeps multiple assignments separate and removes the selected assignment", () => {
    const { commitShadowAssignment } = renderChipList([
      { memberName: "Josh", shadow: { memberId: "m2", kind: "shadow" } },
      {
        memberName: "Alexandra Montgomery-Smith",
        shadow: { memberId: "m3", kind: "reverse_shadow" },
      },
    ]);

    expect(screen.getAllByTitle(/^(Shadow|Reverse shadow):/)).toHaveLength(2);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove Reverse shadow: Alexandra Montgomery-Smith",
      }),
    );
    expect(commitShadowAssignment).toHaveBeenCalledWith({
      serviceId: "o1",
      cellKey: "p1::0",
      basePositionId: "p1",
      memberId: "m3",
      shadowKind: "reverse_shadow",
      action: "remove",
    });
    expect(commitShadowAssignment).toHaveBeenCalledTimes(1);
  });
});
