import Select from "../../components/Select/Select";
import Toggle from "../../components/Toggle/Toggle";
import { useSelector } from "../../hooks";
import { selectDisplayOutputs } from "../../store/displayOutputsSlice";
import { DISPLAY_OUTPUT_TYPE_LABELS } from "../../utils/displayOutputs";
import type { DisplayOutput } from "../../utils/displayOutputs";
import { isSupportedDisplayMirrorTypePair } from "../../utils/displayMirrorCompatibility";
import useDisplayMirrorSettings from "./useDisplayMirrorSettings";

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
  if (eligible.length === 0 && !setting?.sourceIds.length) return null;

  return (
    <section className="mt-2 rounded border border-white/10 bg-black/15 p-2" aria-label={`Mirror sources for ${output.name}`}>
      <h3 className="text-xs font-semibold text-gray-100">Mirror sources</h3>
      {!mirror.ready && <p role="status" className="mt-1 text-[11px] text-gray-400">Loading mirror settings...</p>}
      {eligible.length === 0 ? (
        <p className="mt-1 text-[11px] text-gray-400">No enabled compatible displays.</p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {eligible.map((source) => (
            <Toggle
              key={source.id}
              label={`${source.name} (${DISPLAY_OUTPUT_TYPE_LABELS[source.type]})`}
              labelClassName="text-xs"
              value={setting?.sourceIds.includes(source.id) ?? false}
              disabled={!mirror.ready || !output.enabled || mirror.isPending(output.id)}
              aria-label={`Allow ${output.name} to mirror ${source.name} (${DISPLAY_OUTPUT_TYPE_LABELS[source.type]})`}
              onChange={(allowed) => void mirror.allowSource(output.id, source.id, allowed)}
            />
          ))}
        </div>
      )}
      {setting && setting.sourceIds.length > 0 && (
        <Select
          className="mt-2 w-full max-w-xs"
          label="Preferred source"
          value={setting.preferredSourceId}
          options={[
            { value: "", label: "First allowed source" },
            ...eligible.filter((source) => setting.sourceIds.includes(source.id)).map((source) => ({ value: source.id, label: `${source.name} (${DISPLAY_OUTPUT_TYPE_LABELS[source.type]})` })),
          ]}
          disabled={!mirror.ready || !output.enabled || mirror.isPending(output.id)}
          onChange={(sourceId) => void mirror.setPreferred(output.id, sourceId)}
        />
      )}
      {!output.enabled && <p className="mt-1 text-[11px] text-gray-400">Enable this display to edit its mirror sources.</p>}
      <p className="mt-1 text-[10px] text-gray-400">Projectors and monitors can mirror each other. Streams can mirror other streams.</p>
    </section>
  );
};

export default DisplayMirrorSources;
