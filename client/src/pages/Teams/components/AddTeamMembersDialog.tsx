import { useEffect, useMemo, useRef, useState } from "react";
import { UserPlus } from "lucide-react";
import Button from "../../../components/Button/Button";
import Checkbox from "../../../components/Checkbox/Checkbox";
import SearchInput from "../../../components/Input/SearchInput";
import Modal from "../../../components/Modal/Modal";
import MemberAvatar from "../../../components/MemberAvatar/MemberAvatar";
import {
  addTeamRosterMemberToTeam,
  type TeamRosterCandidate,
} from "../../../api/auth";
import type { TeamRecord, TeamRosterMember } from "../../../api/authTypes";
import { selectTeamRosterCandidates } from "../teamRosterCandidates";
import { memberName } from "../teamsUtils";

type Props = {
  open: boolean;
  churchId: string;
  team: TeamRecord;
  members: readonly TeamRosterCandidate[];
  rosterMembersComplete: boolean;
  rosterLoading?: boolean;
  rosterScopeKey: string;
  onClose: () => void;
  onAdded: (team: TeamRecord, member: TeamRosterCandidate & Pick<TeamRosterMember, "churchId">) => void;
  onBatchAdded?: (memberIds: string[]) => void | Promise<void>;
  onCreateNew: (searchName: string) => void;
};

const AddTeamMembersDialog = ({
  open,
  churchId,
  team,
  members,
  rosterMembersComplete,
  rosterLoading = false,
  rosterScopeKey,
  onClose,
  onAdded,
  onBatchAdded,
  onCreateNew,
}: Props) => {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [feedback, setFeedback] = useState("");
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const currentScopeKey = `${rosterScopeKey}:${churchId}:${team.teamId}`;
  const scopeKeyRef = useRef(currentScopeKey);
  scopeKeyRef.current = currentScopeKey;

  const eligibleCandidates = useMemo(
    () => selectTeamRosterCandidates({ members, teamMemberIds: team.memberIds || [] }),
    [members, team.memberIds],
  );
  const visibleCandidates = useMemo(
    () => selectTeamRosterCandidates({
      members,
      teamMemberIds: team.memberIds || [],
      query,
    }),
    [members, query, team.memberIds],
  );
  const eligibleIds = useMemo(
    () => new Set(eligibleCandidates.map(({ memberId }) => memberId)),
    [eligibleCandidates],
  );
  const selectedIds = selected.filter((memberId) => eligibleIds.has(memberId));
  const candidatesById = useMemo(
    () => new Map(eligibleCandidates.map((candidate) => [candidate.memberId, candidate])),
    [eligibleCandidates],
  );

  useEffect(() => {
    setQuery("");
    setSelected([]);
    setFeedback("");
  }, [currentScopeKey]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const resetAndClose = () => {
    if (adding) return;
    setQuery("");
    setSelected([]);
    setFeedback("");
    onClose();
  };

  const toggleCandidate = (memberId: string, checked: boolean) => {
    setSelected((current) => {
      if (checked) return current.includes(memberId) ? current : [...current, memberId];
      return current.filter((id) => id !== memberId);
    });
  };

  const addSelected = async () => {
    if (submittingRef.current || selectedIds.length === 0) return;
    const operationScopeKey = currentScopeKey;
    submittingRef.current = true;
    setAdding(true);
    setFeedback("");
    const failed: string[] = [];
    const successfulMemberIds: string[] = [];
    let added = 0;
    for (const memberId of selectedIds) {
      if (!mountedRef.current) break;
      if (scopeKeyRef.current !== operationScopeKey) break;
      const candidate = candidatesById.get(memberId);
      if (!candidate) continue;
      try {
        const result = await addTeamRosterMemberToTeam(churchId, team.teamId, memberId);
        if (!mountedRef.current) break;
        if (scopeKeyRef.current !== operationScopeKey) continue;
        onAdded(result.team, { ...candidate, ...result.member });
        setSelected((current) => current.filter((id) => id !== memberId));
        successfulMemberIds.push(memberId);
        added += 1;
      } catch {
        if (mountedRef.current && scopeKeyRef.current === operationScopeKey) failed.push(memberId);
      }
    }
    submittingRef.current = false;
    if (!mountedRef.current) return;
    setAdding(false);
    if (scopeKeyRef.current === operationScopeKey) {
      if (successfulMemberIds.length) void onBatchAdded?.(successfulMemberIds);
      setSelected(failed);
      setFeedback(failed.length
        ? `${added} added. ${failed.length} could not be added; try the remaining members again.`
        : `${added} ${added === 1 ? "member" : "members"} added to ${team.name}.`);
    }
  };

  const emptyMessage = query.trim()
    ? "No active members match this search."
    : "No active members are available to add.";

  return (
    <Modal
      isOpen={open}
      onClose={resetAndClose}
      title={`Add members to ${team.name}`}
      description="Choose active members who are not already on this team."
      size="md"
      busy={adding}
    >
      <div className="space-y-4">
        <SearchInput
          label="Search active members"
          labelStyle="compactLight"
          value={query}
          onChange={(value) => {
            setQuery(String(value));
            setFeedback("");
          }}
          placeholder="Search by name"
          showSearchIconWhenEmpty
          disabled={adding}
        />
        {rosterLoading ? (
          <p role="status" className="text-sm text-gray-300">Loading members…</p>
        ) : null}
        {!rosterLoading && !rosterMembersComplete ? (
          <p role="status" className="text-sm text-amber-200">
            The roster has reached the 5,000-member load limit. This list may be incomplete.
          </p>
        ) : null}
        {!rosterLoading && visibleCandidates.length === 0 ? (
          <p className="text-sm text-gray-400">{emptyMessage}</p>
        ) : null}
        {!rosterLoading && visibleCandidates.length > 0 ? (
          <ul
            className="max-h-[min(24rem,45vh)] space-y-1 overflow-y-auto overscroll-contain"
            aria-label="Members available to add"
          >
            {visibleCandidates.map((candidate) => {
              const name = memberName(candidate);
              return (
                <li key={candidate.memberId}>
                  <Checkbox
                    label={(
                      <span className="flex min-w-0 items-center gap-2">
                        <MemberAvatar profileImageUrl={candidate.profileImageUrl} memberName={name} className="h-8 w-8" />
                        <span className="truncate" style={{ lineHeight: "1.25rem" }}>{name}</span>
                      </span>
                    )}
                    checked={selectedIds.includes(candidate.memberId)}
                    disabled={adding}
                    onCheckedChange={(checked) => toggleCandidate(candidate.memberId, checked)}
                  />
                </li>
              );
            })}
          </ul>
        ) : null}
        {feedback ? <p role="status" className="text-sm text-cyan-100">{feedback}</p> : null}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-700/60 pt-3">
          <p className="text-sm text-gray-300">{selectedIds.length} selected</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="tertiary" disabled={adding} onClick={() => onCreateNew(query)}>Create new member</Button>
            <Button type="button" variant="cta" svg={UserPlus} disabled={!selectedIds.length || adding || rosterLoading} onClick={() => void addSelected()}>
              {adding ? "Adding…" : `Add ${selectedIds.length || "members"}`}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default AddTeamMembersDialog;
