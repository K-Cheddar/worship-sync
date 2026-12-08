import assert from "node:assert/strict";

export const replaceSection = (source, startMarker, endMarker, replacement, patchedMarker) => {
  const existingPatchStart = source.indexOf(patchedMarker);
  if (existingPatchStart !== -1) {
    const patchLineStart = source.lastIndexOf("\n", existingPatchStart) + 1;
    const patchLineEnd = source.indexOf("\n", existingPatchStart);
    const existingPatchEnd = source.indexOf(endMarker, existingPatchStart);
    assert.notEqual(patchLineEnd, -1, `Could not find patch marker line end: ${patchedMarker}`);
    assert.notEqual(existingPatchEnd, -1, `Could not find patch end marker: ${endMarker}`);
    const endLineStart = source.lastIndexOf("\n", existingPatchEnd) + 1;
    const existingSection = source.slice(patchLineStart, endLineStart);
    const firstLine = existingSection.slice(0, existingSection.indexOf("\n"));
    const normalizedFirstLine = firstLine.replace(
      /^(?:\/\/\s*)+(?=Maintained compatibility patch\b)/,
      "// ",
    );
    const normalizedSection = `${normalizedFirstLine}${existingSection.slice(existingSection.indexOf("\n"))}`;
    const expectedSection = `${replacement.trimEnd()}\n\n`;
    if (normalizedSection === expectedSection) return source;
    return `${source.slice(0, patchLineStart)}${expectedSection}${source.slice(endLineStart)}`;
  }
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Could not find patch start marker: ${startMarker}`);
  assert.notEqual(end, -1, `Could not find patch end marker: ${endMarker}`);
  return `${source.slice(0, start)}${replacement.trimEnd()}\n\n${source.slice(end)}`;
};
