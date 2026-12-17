import Select from "../../components/Select/Select";
import { useSelector } from "../../hooks";
import { selectDisplayOutputs } from "../../store/displayOutputsSlice";
import { DISPLAY_OUTPUT_TYPE_LABELS } from "../../utils/displayOutputs";
import type { DisplayOutput } from "../../utils/displayOutputs";
import { isSupportedDisplayMirrorTypePair } from "../../utils/displayMirrorCompatibility";
import useDisplayMirrorSettings from "./useDisplayMirrorSettings";

const getMirrorSourceLabels = (sources: DisplayOutput[]) => {
  const counts = new Map<string, number>();
  for (const source of sources) {
    const key = source.name.trim().toLocaleLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map(
    sources.map((source) => [
      source.id,
      (counts.get(source.name.trim().toLocaleLowerCase()) ?? 0) > 1
        ? `${source.name} (${DISPLAY_OUTPUT_TYPE_LABELS[source.type]})`
        : source.name,
    ]),
  );
};

const DisplayMirrorSources = ({ output }: { output: DisplayOutput }) => {
  const outputs = useSelector(selectDisplayOutputs);
  const mirror = useDisplayMirrorSettings();
  const setting = mirror.settings(output.id);
  const eligible = outputs.filter(
    (candidate) =>
      candidate.id !== output.id &&
      candidate.enabled &&
      isSupportedDisplayMirrorTypePair(output.type, candidate.type),
  );
  const labels = getMirrorSourceLabels(eligible);
  const selectedSourceId = setting?.sourceIds[0] ?? "";

  return (
    <section
      className="mt-2 rounded border border-white/10 bg-black/15 p-2"
      aria-label={`Mirror source for ${output.name}`}
    >
      {!mirror.ready ? (
        <p role="status" className="text-[11px] text-gray-400">
          Loading mirror settings...
        </p>
      ) : (
        <Select
          className="w-full max-w-xs"
          label="Mirror source"
          value={selectedSourceId}
          options={[
            { value: "", label: "None" },
            ...eligible.map((source) => ({
              value: source.id,
              label: labels.get(source.id) ?? source.name,
            })),
          ]}
          disabled={!output.enabled || mirror.isPending(output.id)}
          onChange={(sourceId) => void mirror.setSource(output.id, sourceId)}
        />
      )}
      {eligible.length === 0 && (
        <p className="mt-1 text-[11px] text-gray-400">
          No enabled compatible displays.
        </p>
      )}
      {!output.enabled && (
        <p className="mt-1 text-[11px] text-gray-400">
          Enable this display to change its mirror source.
        </p>
      )}
    </section>
  );
};

export default DisplayMirrorSources;
