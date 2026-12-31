import { useEffect, useState } from "react";
import { LayoutTemplate, Trash2 } from "lucide-react";
import Button from "../../components/Button/Button";
import Input from "../../components/Input/Input";
import Modal from "../../components/Modal/Modal";
import Checkbox from "../../components/Checkbox/Checkbox";
import Spinner from "../../components/Spinner/Spinner";
import { useToast } from "../../context/toastContext";
import {
  deleteServicePlanTemplate,
  listServicePlanTemplates,
  saveServicePlanTemplate,
} from "../../api/auth";
import { showApiErrorToast } from "../../utils/apiErrorToast";
import { cloneSectionsForTemplate } from "./servicePlanDraftUtils";
import type {
  ServicePlanSection,
  ServicePlanTemplate,
} from "../../types/servicePlan";
import type { ServicePlanTemplateResource } from "./servicePlanTemplateResource";

export type ServicePlanTemplateModalMode = "apply" | "save";

type ServicePlanTemplateModalProps = {
  mode: ServicePlanTemplateModalMode;
  churchId: string;
  /** Scopes/labels templates for the service being planned. */
  serviceId: string;
  serviceName: string;
  /** The plan's current sections — the source when saving a template. */
  sections: ServicePlanSection[];
  onClose: () => void;
  onApply: (template: ServicePlanTemplate) => void;
  /** Optional shared catalog; omitted by standalone Services callers. */
  templateResource?: ServicePlanTemplateResource;
};

/**
 * Applies a saved order-of-service skeleton to this plan, or saves this plan's
 * structure as a new/updated one. Templates carry the repeating parts —
 * structure, timings, notes and microphones — while the per-week song,
 * scripture and assignment picks are stripped on the way in and on the way out
 * (see cloneSectionsForTemplate).
 */
const ServicePlanTemplateModal = ({
  mode,
  churchId,
  serviceId,
  serviceName,
  sections,
  onClose,
  onApply,
  templateResource,
}: ServicePlanTemplateModalProps) => {
  const { showToast } = useToast();
  const [standaloneTemplates, setStandaloneTemplates] = useState<ServicePlanTemplate[]>([]);
  const [standaloneLoading, setStandaloneLoading] = useState(true);
  const templates = templateResource?.data ?? standaloneTemplates;
  const loading = templateResource
    ? !templateResource.loaded && templateResource.loading
    : standaloneLoading;
  const templateResourceLoaded = templateResource?.loaded;
  const ensureTemplateResourceLoaded = templateResource?.ensureLoaded;
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [scopeToService, setScopeToService] = useState(true);
  const [overwriteId, setOverwriteId] = useState("");

  useEffect(() => {
    if (templateResourceLoaded !== undefined) {
      if (!templateResourceLoaded) {
        void ensureTemplateResourceLoaded?.().catch((error: unknown) => {
          showApiErrorToast(showToast, error, "Could not load templates.");
        });
      }
      return undefined;
    }
    let cancelled = false;
    setStandaloneLoading(true);
    listServicePlanTemplates(churchId)
      .then((res) => {
        if (!cancelled) setStandaloneTemplates(res.templates);
      })
      .catch((error) => {
        if (!cancelled) {
          showApiErrorToast(showToast, error, "Could not load templates.");
        }
      })
      .finally(() => {
        if (!cancelled) setStandaloneLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    churchId,
    ensureTemplateResourceLoaded,
    showToast,
    templateResourceLoaded,
  ]);

  // Templates tied to this service are the likely pick, so they lead.
  const forThisService = templates.filter((t) => t.serviceId === serviceId);
  const general = templates.filter((t) => t.serviceId !== serviceId);
  const ordered = [...forThisService, ...general];

  const handleApply = (template: ServicePlanTemplate) => {
    onApply(template);
    onClose();
  };

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      const response = await saveServicePlanTemplate(churchId, {
        name: trimmed,
        ...(scopeToService ? { serviceId } : {}),
        sections: cloneSectionsForTemplate(sections),
        ...(overwriteId ? { templateId: overwriteId } : {}),
      });
      templateResource?.upsert?.(response.template);
      showToast(
        overwriteId ? `Updated "${trimmed}".` : `Saved "${trimmed}" as a template.`,
        "success",
      );
      onClose();
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not save this template.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (template: ServicePlanTemplate) => {
    try {
      await deleteServicePlanTemplate(churchId, template.templateId);
      templateResource?.remove?.(template.templateId);
      setStandaloneTemplates((current) =>
        current.filter((item) => item.templateId !== template.templateId),
      );
      if (overwriteId === template.templateId) setOverwriteId("");
      showToast(`Deleted "${template.name}".`, "success");
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not delete this template.");
    }
  };

  const countItems = (template: ServicePlanTemplate) =>
    template.sections.reduce((total, section) => total + section.elements.length, 0);

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={mode === "apply" ? "Apply a template" : "Save as template"}
      size="md"
    >
      <div className="space-y-3">
        {mode === "save" ? (
          <div className="space-y-3">
            <Input
              label="Template name"
              labelClassName="text-gray-100"
              placeholder="e.g. Standard Sabbath"
              value={name}
              disabled={saving}
              onChange={(value) => setName(String(value))}
            />
            <Checkbox
              label={`Prefer for ${serviceName}`}
              checked={scopeToService}
              disabled={saving}
              onCheckedChange={setScopeToService}
            />
            <p className="text-xs text-gray-400">
              Checked templates sort first for this service. All templates remain
              available to every service.
              Saves structure, timings, notes and microphones — not
              songs, scripture or assignments.
            </p>
            {ordered.length > 0 ? (
              <div className="space-y-1">
                <p className="text-sm font-semibold text-gray-100">
                  Or replace an existing one
                </p>
                <ul className="scrollbar-variable max-h-40 space-y-1 overflow-y-auto rounded-md border border-gray-700 bg-gray-950/60 p-1">
                  {ordered.map((template) => (
                    <li key={template.templateId}>
                      <Button
                        type="button"
                        variant="tertiary"
                        wrap
                        className="w-full justify-start"
                        aria-pressed={overwriteId === template.templateId}
                        onClick={() => {
                          const isSelected = overwriteId === template.templateId;
                          setOverwriteId(isSelected ? "" : template.templateId);
                          if (!isSelected) setName(template.name);
                        }}
                      >
                        {overwriteId === template.templateId ? "Replacing: " : ""}
                        {template.name}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <Button
              type="button"
              disabled={saving || !name.trim()}
              onClick={handleSave}
            >
              {saving ? "Saving…" : overwriteId ? "Replace template" : "Save template"}
            </Button>
          </div>
        ) : loading ? (
          <div className="flex items-center gap-2 text-sm text-gray-300">
            <Spinner /> Loading templates…
          </div>
        ) : ordered.length === 0 ? (
          <p className="text-sm text-gray-400">
            No templates yet. Build a plan you like, then use &ldquo;Save as
            template&rdquo; to reuse its structure.
          </p>
        ) : (
          <div className="space-y-2">
            {sections.length > 0 ? (
              <p className="text-sm text-amber-200" role="status">
                Applying a template replaces this plan&apos;s current outline.
              </p>
            ) : null}
            <ul className="scrollbar-variable max-h-80 space-y-1 overflow-y-auto rounded-md border border-gray-700 bg-gray-950/60 p-1">
              {ordered.map((template) => (
                <li key={template.templateId} className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="tertiary"
                    svg={LayoutTemplate}
                    iconSize="sm"
                    wrap
                    className="min-w-0 flex-1 items-start justify-start"
                    aria-label={`Apply template ${template.name}`}
                    onClick={() => handleApply(template)}
                  >
                    <span className="min-w-0 flex-1 whitespace-normal break-words text-left">
                      {template.name}
                    </span>
                    <span className="ml-2 min-w-0 text-left text-xs text-gray-400">
                      {template.sections.length} sections · {countItems(template)} items
                      {template.serviceId === serviceId ? ` · ${serviceName}` : ""}
                    </span>
                  </Button>
                  <Button
                    type="button"
                    variant="tertiary"
                    iconSize="sm"
                    svg={Trash2}
                    aria-label={`Delete template ${template.name}`}
                    onClick={() => handleDelete(template)}
                  />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
};

export default ServicePlanTemplateModal;
