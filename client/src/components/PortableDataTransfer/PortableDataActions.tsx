import { useContext, useState, type ReactNode } from "react";
import { Download, FileUp, MoreHorizontal } from "lucide-react";
import { GlobalInfoContext } from "@/context/globalInfo";
import type { PortableDataType, TeamRecord } from "../../api/authTypes";
import Button from "@/components/Button/Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/DropdownMenu";
import PortableDataImportDialog from "./PortableDataImportDialog";
import { downloadPortableCsv } from "./portableDataTransfer";

const PortableDataActions = ({
  type,
  onImported,
  teams,
  destinationTeamId,
  additionalActions,
  menuLabel = "More data options",
}: {
  type: PortableDataType;
  onImported?: () => void | Promise<void>;
  teams?: TeamRecord[];
  destinationTeamId?: string;
  additionalActions?: ReactNode;
  menuLabel?: string;
}) => {
  const { churchId, role } = useContext(GlobalInfoContext) || {};
  const [importOpen, setImportOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const canTransferData = role === "admin" && Boolean(churchId);
  if (!canTransferData && !additionalActions) return null;

  const exportCsv = async () => {
    if (busy || !churchId) return;
    setBusy(true);
    setMessage("");
    try {
      await downloadPortableCsv(churchId, type);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not download this file. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="tertiary"
            padding="p-0"
            className="justify-center"
            aria-label={menuLabel}
          >
            <MoreHorizontal className="size-5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {additionalActions}
          {additionalActions && canTransferData ? <DropdownMenuSeparator /> : null}
          {canTransferData ? <>
          <DropdownMenuItem onSelect={() => setImportOpen(true)}>
            <FileUp className="mr-2 size-4" aria-hidden />
            Import CSV…
          </DropdownMenuItem>
          <DropdownMenuItem disabled={busy} onSelect={() => void exportCsv()}>
            <Download className="mr-2 size-4" aria-hidden />
            {busy ? "Preparing CSV…" : "Export CSV"}
          </DropdownMenuItem>
          </> : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {message ? <span role="status" className="sr-only">{message}</span> : null}
      {canTransferData ? (
        <PortableDataImportDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          churchId={churchId || ""}
          type={type}
          teams={teams}
          destinationTeamId={destinationTeamId}
          onImported={onImported}
        />
      ) : null}
    </>
  );
};

export default PortableDataActions;
