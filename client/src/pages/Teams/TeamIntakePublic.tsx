import { useEffect, useMemo, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { Send } from "lucide-react";
import { cn } from "@/utils/cnHelper";
import Button from "../../components/Button/Button";
import { ChurchLogoImg } from "../../components/ChurchLogoImg";
import Input from "../../components/Input/Input";
import Checkbox from "../../components/Checkbox/Checkbox";
import Select from "../../components/Select/Select";
import TextArea from "../../components/TextArea/TextArea";
import Spinner from "../../components/Spinner/Spinner";
import {
  getTeamIntakePreview,
  submitTeamIntake,
  type TeamIntakeSubmissionPayload,
} from "../../api/auth";
import type { TeamIntakePreview } from "../../api/authTypes";
import BlockoutDatesField from "./components/BlockoutDatesField";
import EntityMultiSelect from "./EntityMultiSelect";
import {
  boardDarkFieldClassName,
  boardFieldLabelClassName,
  boardFieldsetDescriptionClassName,
  boardHeaderClassName,
  boardIntakeFormSectionClassName,
  boardPublicPageClassName,
} from "./teamsStyles";
import { formatPlainDateRangeLabel, formatShortOccurrenceDate } from "./teamsUtils";
import {
  DEFAULT_INTAKE_FORM_COPY,
  DEFAULT_TEAM_AVAILABILITY_INSTRUCTIONS,
  DEFAULT_TEAM_AVAILABILITY_WELCOME,
  resolveIntakeCopy,
} from "./intakeFormCopy";
import { resolveIntakeFormFields } from "./intakeFormFields";
import BirthDateField from "./components/BirthDateField";
import {
  DEFAULT_SERVING_FREQUENCY,
  emptyRecurringAvailability,
  recurringAvailabilityWeekOptions,
  servingFrequencyOptions,
} from "./memberPreferences";
import { showApiErrorToast } from "../../utils/apiErrorToast";
import { getBirthDateValidationError } from "../../utils/birthDate";
import { useToast } from "../../context/toastContext";

type PreviewPosition = TeamIntakePreview["positions"][number];
type MemberDetailField = "title" | "firstName" | "lastName" | "birthDate" | "email";
type MemberDetailErrors = Partial<Record<MemberDetailField, string>>;
const PERSONAL_INFORMATION_FIELDS: MemberDetailField[] = [
  "title",
  "firstName",
  "lastName",
  "birthDate",
  "email",
];

const emptyPayload = (): TeamIntakeSubmissionPayload => ({
  firstName: "",
  lastName: "",
  email: "",
  title: "",
  birthDate: null,
  positionIds: [],
  occurrenceAvailability: {},
  blockoutRanges: [],
  notes: "",
  servingFrequency: DEFAULT_SERVING_FREQUENCY,
  recurringAvailability: emptyRecurringAvailability(),
});

const TeamIntakePublic = () => {
  const { token: routeToken = "" } = useParams();
  const location = useLocation();
  const [params] = useSearchParams();
  const token = routeToken || params.get("token") || "";
  const personalizedRoute = location.pathname.startsWith("/a/");
  const { showToast } = useToast();
  const [preview, setPreview] = useState<TeamIntakePreview | null>(null);
  const [payload, setPayload] = useState<TeamIntakeSubmissionPayload>(emptyPayload);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<MemberDetailErrors>({});
  const [availabilityChoice, setAvailabilityChoice] = useState<"dates" | "none" | null>(null);

  const clearFieldError = (field: MemberDetailField) => {
    setFieldErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setPayload(emptyPayload());
    setAvailabilityChoice(null);
    setSubmitted(false);
    setError("");
    setFieldErrors({});
    getTeamIntakePreview(token, { personalized: personalizedRoute })
      .then((response) => {
        if (!cancelled) setPreview(response);
      })
      .catch((loadError) => {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Could not load this form.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [personalizedRoute, token]);

  /** Render only form-enabled fields, and only missing fields on recipient links. */
  const enabledFields = preview ? resolveIntakeFormFields(preview.form) : [];
  const isPersonalized = Boolean(preview?.recipient);
  const isDedicatedAvailabilityForm = preview?.form.purpose === "team_availability";
  const isGeneralDedicatedAvailabilityForm = isDedicatedAvailabilityForm && !isPersonalized;
  const collectsAvailability = Boolean(
    enabledFields.includes("availability") &&
      preview?.form.availabilityOccurrences?.length,
  );
  const missingPersonalFields = new Set(preview?.recipient?.missingFields || []);
  const personalInformationFields = PERSONAL_INFORMATION_FIELDS.filter(
    (field) =>
      (isGeneralDedicatedAvailabilityForm &&
        ["firstName", "lastName", "email"].includes(field)) ||
      (enabledFields.includes(field) &&
        (!isPersonalized || missingPersonalFields.has(field))),
  );
  const shouldCollectPersonalField = (field: MemberDetailField) =>
    personalInformationFields.includes(field);
  const isRequiredPersonalField = (field: MemberDetailField) =>
    shouldCollectPersonalField(field) &&
    !(isDedicatedAvailabilityForm && field === "email");

  const churchLogoUrl = preview?.churchLogoUrl?.trim() || "";

  const submit = async () => {
    const currentPreview = preview;
    if (!currentPreview) return;
    const nextFieldErrors: MemberDetailErrors = {};
    if (isRequiredPersonalField("title") && !payload.title?.trim()) {
      nextFieldErrors.title = "Enter your title.";
    }
    if (isRequiredPersonalField("firstName") && !payload.firstName.trim()) {
      nextFieldErrors.firstName = "Enter your first name.";
    }
    if (isRequiredPersonalField("lastName") && !payload.lastName.trim()) {
      nextFieldErrors.lastName = "Enter your last name.";
    }
    if (isRequiredPersonalField("birthDate") && !payload.birthDate) {
      nextFieldErrors.birthDate = "Enter your birthday.";
    }
    if (isRequiredPersonalField("email") && !payload.email?.trim()) {
      nextFieldErrors.email = "Enter your email.";
    }
    const normalizedEmail = payload.email?.trim().toLowerCase() || "";
    if (
      shouldCollectPersonalField("email") &&
      normalizedEmail &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
    ) {
      nextFieldErrors.email = "Enter a valid email address.";
    }

    const missingMemberDetailFields = [
      isRequiredPersonalField("title") && !payload.title?.trim()
        ? "title"
        : "",
      isRequiredPersonalField("firstName") && !payload.firstName.trim()
        ? "first name"
        : "",
      isRequiredPersonalField("lastName") && !payload.lastName.trim()
        ? "last name"
        : "",
      isRequiredPersonalField("birthDate") && !payload.birthDate
        ? "birthday"
        : "",
      isRequiredPersonalField("email") && !payload.email?.trim()
        ? "email"
        : "",
    ].filter(Boolean);
    if (missingMemberDetailFields.length > 0) {
      setFieldErrors(nextFieldErrors);
      if (
        missingMemberDetailFields.includes("first name") &&
        missingMemberDetailFields.includes("last name") &&
        missingMemberDetailFields.length === 2
      ) {
        showToast("First and last name are required.", "neutral");
        return;
      }
      const labels = missingMemberDetailFields.map(
        (field) => `${field[0].toUpperCase()}${field.slice(1)}`,
      );
      const message =
        labels.length === 1
          ? `${labels[0]} is required.`
          : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)} are required.`;
      showToast(message, "neutral");
      return;
    }
    const birthdayError = isPersonalized && !shouldCollectPersonalField("birthDate")
      ? ""
      : getBirthDateValidationError(payload.birthDate);
    if (birthdayError) {
      setFieldErrors({ birthDate: birthdayError });
      showToast(birthdayError, "neutral");
      return;
    }
    if (nextFieldErrors.email) {
      setFieldErrors(nextFieldErrors);
      showToast(nextFieldErrors.email, "neutral");
      return;
    }
    if (collectsAvailability && !availabilityChoice) {
      showToast(
        "Select at least one service date or indicate that none work.",
        "neutral",
      );
      return;
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      const occurrenceIds = collectsAvailability
        ? currentPreview.form.availabilityOccurrences.map(({ occurrenceId }) => occurrenceId)
        : [];
      const occurrenceAvailability = collectsAvailability
        ? Object.fromEntries(
            occurrenceIds.map((occurrenceId) => [
              occurrenceId,
              availableOccurrenceIds.includes(occurrenceId)
                ? "available"
                : "unavailable",
            ]),
          ) as Record<string, "available" | "unavailable">
        : payload.occurrenceAvailability;
      await submitTeamIntake(
        token,
        {
          ...payload,
          firstName: payload.firstName.trim(),
          lastName: payload.lastName.trim(),
          email: normalizedEmail,
          occurrenceAvailability,
          ...(preview?.recipient?.availabilityRevision
            ? { availabilityRevision: preview.recipient.availabilityRevision }
            : {}),
          ...(collectsAvailability
            ? { availabilityOccurrenceIds: occurrenceIds }
            : {}),
        },
        { personalized: isPersonalized },
      );
      setSubmitted(true);
    } catch (submitError) {
      showApiErrorToast(showToast, submitError, "Could not submit this form.");
    } finally {
      setSubmitting(false);
    }
  };

  const submitLabel = isDedicatedAvailabilityForm
    ? "Submit availability"
    : isPersonalized
      ? "Submit response"
      : "Submit form";

  // Group positions under their team so submitters can skip teams that aren't
  // theirs. The server already scopes which teams appear.
  const positionGroups = useMemo(() => {
    if (!preview) return [];
    const previewTeams = preview.teams || [];
    const teamName = new Map(previewTeams.map((team) => [team.teamId, team.name]));
    const order = previewTeams.map((team) => team.teamId);
    const byTeam = new Map<string, PreviewPosition[]>();
    preview.positions.forEach((position) => {
      const list = byTeam.get(position.teamId) || [];
      list.push(position);
      byTeam.set(position.teamId, list);
    });
    const teamIds = [
      ...order.filter((id) => byTeam.has(id)),
      ...[...byTeam.keys()].filter((id) => !order.includes(id)),
    ];
    return teamIds.map((teamId) => ({
      teamId,
      name: teamName.get(teamId) || "Other positions",
      positions: byTeam.get(teamId) || [],
    }));
  }, [preview]);
  // Headers only earn their keep once more than one team is on the form.
  const showTeamHeaders = positionGroups.length > 1;

  const positionOptions = useMemo(
    () =>
      positionGroups.flatMap((group) =>
        group.positions.map((position) => ({
          id: position.positionId,
          label: position.name,
          icon: position.icon,
          sublabel: showTeamHeaders ? group.name : undefined,
        })),
      ),
    [positionGroups, showTeamHeaders],
  );

  const availableOccurrenceIds = useMemo(
    () =>
      Object.entries(payload.occurrenceAvailability)
        .filter(([, status]) => status === "available")
        .map(([occurrenceId]) => occurrenceId),
    [payload.occurrenceAvailability],
  );

  if (loading) {
    return (
      <main className={cn(boardPublicPageClassName, "flex items-center justify-center")}>
        <Spinner width="40px" borderWidth="4px" />
      </main>
    );
  }

  if (error || !preview) {
    return (
      <main className={boardPublicPageClassName}>
        <div className="mx-auto w-full max-w-4xl">
          <div className="rounded-xl border border-red-400/40 bg-red-950/40 p-6">
            <h1 className="text-xl font-semibold text-stone-50">Form unavailable</h1>
            <p className="mt-2 text-sm text-red-100/80">
              {error || "This form could not be loaded."}
            </p>
          </div>
        </div>
      </main>
    );
  }

  if (submitted) {
    return (
      <main className={boardPublicPageClassName}>
        <div className="mx-auto w-full max-w-4xl">
          <header className={boardHeaderClassName}>
            <p className="text-sm font-semibold uppercase tracking-[0.25em] text-amber-300">
              {collectsAvailability ? "Team availability" : "Team intake"}
            </p>
            <div className="mt-3 flex min-w-0 items-start gap-3 sm:items-center sm:gap-4">
              {churchLogoUrl ? (
                <ChurchLogoImg src={churchLogoUrl} variant="board-attendee" />
              ) : null}
              <h1 className="min-w-0 flex-1 text-3xl font-semibold sm:text-4xl">
              {preview.recipient?.firstName || payload.firstName
                ? `Thanks, ${preview.recipient?.firstName || payload.firstName}.`
                : "Thanks."}
              </h1>
            </div>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-stone-300 sm:text-base">
              {isDedicatedAvailabilityForm
                ? "Your availability was submitted. You can close this page."
                : "Your response was submitted. You can close this page."}
            </p>
          </header>
        </div>
      </main>
    );
  }

  return (
    <main className={boardPublicPageClassName}>
      <div className="mx-auto w-full max-w-4xl">
        <header className={boardHeaderClassName}>
          <p className="text-sm font-semibold uppercase tracking-[0.25em] text-amber-300">
            {collectsAvailability ? "Team availability" : "Team intake"}
          </p>
          <div className="mt-3 flex min-w-0 items-start gap-3 sm:items-center sm:gap-4">
            {churchLogoUrl ? (
              <ChurchLogoImg src={churchLogoUrl} variant="board-attendee" alt={preview.churchName} />
            ) : null}
            <h1 className="min-w-0 flex-1 text-3xl font-semibold sm:text-4xl">
              {preview.form.name}
            </h1>
          </div>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-stone-300 sm:text-base">
            {preview.churchName} ·{" "}
            {formatPlainDateRangeLabel(preview.form.startDate, preview.form.endDate)}
          </p>
          {isPersonalized ? (
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-300">
              Hi {preview.recipient?.firstName || "there"}!
            </p>
          ) : null}
          <p className="mt-2 max-w-2xl whitespace-pre-line text-sm leading-relaxed text-stone-400">
            {resolveIntakeCopy(
              preview.form.welcomeMessage,
              isDedicatedAvailabilityForm
                ? DEFAULT_TEAM_AVAILABILITY_WELCOME
                : DEFAULT_INTAKE_FORM_COPY.welcome,
            )}
          </p>
        </header>

        <section className={cn(boardIntakeFormSectionClassName, "mt-4 space-y-6")}>
          {personalInformationFields.length > 0 ? (
            <fieldset
              aria-label={
                isGeneralDedicatedAvailabilityForm
                  ? "Your information"
                  : "Personal information"
              }
              className="grid grid-cols-12 gap-3 rounded-md border border-stone-700 bg-stone-950/20 p-4"
            >
              {shouldCollectPersonalField("title") ? (
                <Input
                  label="Title"
                  value={payload.title || ""}
                  placeholder="Pastor, Dr., Mrs., etc."
                  errorText={fieldErrors.title}
                  labelClassName={boardFieldLabelClassName}
                  inputClassName={boardDarkFieldClassName}
                  className="col-span-12 sm:col-span-2"
                  required={isRequiredPersonalField("title")}
                  onChange={(title) => {
                    clearFieldError("title");
                    setPayload((current) => ({ ...current, title: String(title) }));
                  }}
                />
              ) : null}
              {shouldCollectPersonalField("firstName") ? (
                <Input
                  label="First name"
                  value={payload.firstName}
                  errorText={fieldErrors.firstName}
                  labelClassName={boardFieldLabelClassName}
                  inputClassName={boardDarkFieldClassName}
                  className={cn(
                    "col-span-6",
                    shouldCollectPersonalField("title") ? "sm:col-span-5" : "sm:col-span-6",
                  )}
                  required={isRequiredPersonalField("firstName")}
                  onChange={(firstName) => {
                    clearFieldError("firstName");
                    setPayload((current) => ({ ...current, firstName: String(firstName) }));
                  }}
                />
              ) : null}
              {shouldCollectPersonalField("lastName") ? (
                <Input
                  label="Last name"
                  value={payload.lastName}
                  errorText={fieldErrors.lastName}
                  labelClassName={boardFieldLabelClassName}
                  inputClassName={boardDarkFieldClassName}
                  className={cn(
                    "col-span-6",
                    shouldCollectPersonalField("title") ? "sm:col-span-5" : "sm:col-span-6",
                  )}
                  required={isRequiredPersonalField("lastName")}
                  onChange={(lastName) => {
                    clearFieldError("lastName");
                    setPayload((current) => ({ ...current, lastName: String(lastName) }));
                  }}
                />
              ) : null}

          {shouldCollectPersonalField("birthDate") ? (
            <BirthDateField
              label="Birthday"
              value={payload.birthDate}
              labelClassName={boardFieldLabelClassName}
              inputClassName={boardDarkFieldClassName}
              className="col-span-12 sm:col-span-6"
              errorText={fieldErrors.birthDate}
              required={isRequiredPersonalField("birthDate")}
              onChange={(birthDate) => {
                clearFieldError("birthDate");
                setPayload((current) => ({
                  ...current,
                  birthDate,
                }));
              }}
            />
          ) : null}

          {/* Intake is the only place most volunteers will ever give us an
              address. Whether it is required is a per-form setting, and the
              label has to say so before they submit — the server rejects a
              missing address, and discovering that after filling the whole
              form is the worst time to learn it. */}
          {shouldCollectPersonalField("email") ? (
            <Input
              label="Email"
              type="email"
              value={payload.email || ""}
              errorText={fieldErrors.email}
              labelClassName={boardFieldLabelClassName}
              inputClassName={boardDarkFieldClassName}
              className="col-span-12 sm:col-span-6"
              required={isRequiredPersonalField("email")}
              onChange={(email) => {
                clearFieldError("email");
                setPayload((current) => ({ ...current, email: String(email) }));
              }}
            />
          ) : null}

            </fieldset>
          ) : null}

          {enabledFields.includes("positions") ? (
            <EntityMultiSelect
            label="Positions"
            description={resolveIntakeCopy(
              preview.form.positionsMessage,
              DEFAULT_INTAKE_FORM_COPY.positions,
            )}
            variant="board-attendee"
            showSearch={false}
            options={positionOptions}
            value={payload.positionIds}
            onChange={(positionIds) =>
              setPayload((current) => ({ ...current, positionIds }))
            }
            />
          ) : null}

          {enabledFields.includes("availability") &&
          preview.form.availabilityOccurrences.length > 0 ? (
            <>
              <EntityMultiSelect
                label={isDedicatedAvailabilityForm
                  ? "Select your available dates."
                  : "Service date availability"}
                description={resolveIntakeCopy(
                  preview.form.availabilityMessage,
                  isDedicatedAvailabilityForm
                    ? DEFAULT_TEAM_AVAILABILITY_INSTRUCTIONS
                    : DEFAULT_INTAKE_FORM_COPY.availability,
                )}
                variant="board-attendee"
                emphasizeSublabel
                options={preview.form.availabilityOccurrences.map((occurrence) => ({
                  id: occurrence.occurrenceId,
                  label: occurrence.name,
                  sublabel: formatShortOccurrenceDate(occurrence.startsAt, preview.serviceTimeZone || "UTC"),
                }))}
                value={availableOccurrenceIds}
                onChange={(occurrenceIds) => {
                  setAvailabilityChoice(occurrenceIds.length ? "dates" : null);
                  setPayload((current) => {
                    const nextAvailability = { ...current.occurrenceAvailability };
                    preview.form.availabilityOccurrences.forEach((occurrence) => {
                      nextAvailability[occurrence.occurrenceId] = occurrenceIds.includes(
                        occurrence.occurrenceId,
                      )
                        ? "available"
                        : "unavailable";
                    });
                    return { ...current, occurrenceAvailability: nextAvailability };
                  });
                }}
              />
              <Checkbox
                className="mt-2"
                label="I'm not available for any of these dates."
                checked={availabilityChoice === "none"}
                onCheckedChange={(checked) => {
                  setAvailabilityChoice(checked ? "none" : null);
                  if (!checked) return;
                  setPayload((current) => ({
                    ...current,
                    occurrenceAvailability: Object.fromEntries(
                      preview.form.availabilityOccurrences.map(({ occurrenceId }) => [
                        occurrenceId,
                        "unavailable",
                      ]),
                    ),
                  }));
                }}
              />
            </>
          ) : null}

          {enabledFields.includes("schedulingFrequency") ? (
            <fieldset className="space-y-3 rounded-md border border-stone-700 bg-stone-950/30 p-4 pt-2">
              <legend className={cn(boardFieldLabelClassName, "px-1")}>
                Scheduling frequency
              </legend>
              <Select
                label="Serving frequency"
                value={payload.servingFrequency || DEFAULT_SERVING_FREQUENCY}
                options={servingFrequencyOptions}
                labelClassName={boardFieldLabelClassName}
                selectClassName={boardDarkFieldClassName}
                onChange={(servingFrequency) =>
                  setPayload((current) => ({
                    ...current,
                    servingFrequency:
                      servingFrequency as TeamIntakeSubmissionPayload["servingFrequency"],
                  }))
                }
              />
            </fieldset>
          ) : null}

          {enabledFields.includes("recurringAvailability") ? (
            <fieldset className="space-y-3 rounded-md border border-stone-700 bg-stone-950/30 p-4 pt-2">
              <legend className={cn(boardFieldLabelClassName, "px-1")}>
                Scheduling preferences
              </legend>
              <fieldset className="space-y-2">
                <legend className="text-sm font-semibold text-stone-100">
                  Weeks you can usually serve
                </legend>
                <p className="text-xs text-stone-400">
                  Leave every option unchecked if any week works.
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  {recurringAvailabilityWeekOptions.map((option) => {
                    const availability =
                      payload.recurringAvailability || emptyRecurringAvailability();
                    return (
                      <Checkbox
                        key={option.value}
                        label={option.label}
                        checked={availability.weeksOfMonth.includes(option.value)}
                        onCheckedChange={(checked) =>
                          setPayload((current) => {
                            const currentAvailability =
                              current.recurringAvailability ||
                              emptyRecurringAvailability();
                            return {
                              ...current,
                              recurringAvailability: {
                                ...currentAvailability,
                                weeksOfMonth: checked
                                  ? [...currentAvailability.weeksOfMonth, option.value].sort()
                                  : currentAvailability.weeksOfMonth.filter(
                                    (week) => week !== option.value,
                                  ),
                              },
                            };
                          })
                        }
                      />
                    );
                  })}
                  <Checkbox
                    label="Last week"
                    checked={Boolean(
                      payload.recurringAvailability?.includeLastWeekOfMonth,
                    )}
                    onCheckedChange={(includeLastWeekOfMonth) =>
                      setPayload((current) => ({
                        ...current,
                        recurringAvailability: {
                          ...(current.recurringAvailability ||
                            emptyRecurringAvailability()),
                          includeLastWeekOfMonth,
                        },
                      }))
                    }
                  />
                </div>
              </fieldset>
            </fieldset>
          ) : null}

          {enabledFields.includes("blockoutDates") ? (
            <BlockoutDatesField
            label="Blockout dates"
            description={`Add days you're away or can't serve within ${formatPlainDateRangeLabel(preview.form.startDate, preview.form.endDate)}.`}
            value={payload.blockoutRanges}
            min={preview.form.startDate}
            max={preview.form.endDate}
            fieldClassName={boardDarkFieldClassName}
            variant="board-attendee"
            onChange={(blockoutRanges) =>
              setPayload((current) => ({ ...current, blockoutRanges }))
            }
            />
          ) : null}

          {enabledFields.includes("notes") ? (
            <TextArea
            label="Notes"
            description={resolveIntakeCopy(
              preview.form.notesMessage,
              DEFAULT_INTAKE_FORM_COPY.notes,
            )}
            descriptionClassName={boardFieldsetDescriptionClassName}
            value={payload.notes || ""}
            labelClassName={boardFieldLabelClassName}
            textareaClassName={cn(boardDarkFieldClassName, "min-h-24")}
            onChange={(notes) => setPayload((current) => ({ ...current, notes }))}
            />
          ) : null}

          <div className="flex justify-center">
            <Button
              variant="cta"
              svg={Send}
              iconSize="sm"
              isLoading={submitting}
              className="w-full justify-center gap-2 py-2 sm:w-48"
              onClick={() => void submit()}
            >
              {submitLabel}
            </Button>
          </div>
        </section>
      </div>
    </main>
  );
};

export default TeamIntakePublic;
