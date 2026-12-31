import {
  buildServicePlanSectionsFromImport,
  buildServicePlanSourceImport,
  guessServicePlanElementType,
} from "./servicePlanFromImport";
import { servicePlanToImportData } from "../../integrations/servicePlanning/servicePlanToImportData";
import { richTextToPlainText } from "../../types/richText";
import { getServicePlanResourceText } from "./servicePlanResources";
import {
  parseServicePlanningImportFromHtml,
  type ServicePlanningImportData,
} from "../../containers/Overlays/eventParser";

describe("guessServicePlanElementType", () => {
  it.each([
    ["Song", "Great Are You Lord", "song"],
    ["Worship", "10,000 Reasons", "song"],
    ["Video", "Baptism testimony", "video"],
    ["Media", "Welcome slide", "image"],
    ["Scripture Reading", "John 3:16", "bible"],
    ["Announcements", "", "announcement"],
    ["Header", "Response", "heading"],
    ["Sermon", "The Good Shepherd", "free"],
    ["Song of Praise", "How Great is Our God (E)", "song"],
    ["Welcome Song", "There's a Welcome Here (C)", "song"],
    // "Praise" alone doesn't make a row a song — these are spoken moments, and
    // the song that follows each one is its own row in the source.
    ["Call to Praise", "Call to Praise", "free"],
    ["Call to Worship", "", "free"],
    ["Praise Report", "Testimony", "free"],
  ] as const)("classifies %s / %s as %s", (elementType, title, expected) => {
    expect(guessServicePlanElementType(elementType, title)).toBe(expected);
  });
});

describe("buildServicePlanSectionsFromImport", () => {
  const data: ServicePlanningImportData = {
    planLabel: "Sunday, Jan 1",
    sections: [
      {
        sectionName: "Call to Worship",
        rows: [
          {
            elementType: "Song",
            title: "Great Are You Lord",
            ledBy: "Jane Doe",
          },
          { elementType: "Song", title: "Unmatched New Song", ledBy: "" },
        ],
      },
      {
        sectionName: "Message",
        rows: [
          {
            elementType: "Message",
            title: "The Good Shepherd",
            ledBy: "Pastor Sam",
          },
        ],
      },
    ],
    teamAssignments: [],
  };
  const songs = [{ _id: "song-1", name: "Great Are You Lord" }];

  it("saves sequence-resolved Service Planning times on imported elements", () => {
    const parsed = parseServicePlanningImportFromHtml(`
      <table class="service-info-table-printout">
        <tr class="datetime"><td>Date:</td><th class="left">May 2, 2026 - 12:51 PM</th></tr>
      </table>
      <table>
        <tr class="divider-1"><td colspan="6">Welcome</td></tr>
        <tr class="main-row"><td>12:56</td><td>5m</td><td>Welcome</td><td>Opening</td><td>Team</td><td></td></tr>
        <tr class="divider-2"><td colspan="6">Music</td></tr>
        <tr class="main-row"><td>1:01</td><td>5m</td><td>Song</td><td>Welcome Song</td><td>Team</td><td></td></tr>
        <tr class="main-row"><td>1:06</td><td>5m</td><td>Prayer</td><td>Opening Prayer</td><td>Pastor</td><td></td></tr>
      </table>
    `);
    const sections = buildServicePlanSectionsFromImport(parsed, songs);

    expect(sections.flatMap((section) => section.elements.map((element) => element.startTime))).toEqual([
      "12:56",
      "13:01",
      "13:06",
    ]);
  });
  it("maps each Service Planning section 1:1 onto a ServicePlanSection", () => {
    const sections = buildServicePlanSectionsFromImport(data, songs);
    expect(sections).toHaveLength(2);
    expect(sections[0].name).toBe("Call to Worship");
    expect(sections[1].name).toBe("Message");
    expect(sections[0].elements).toHaveLength(2);
    expect(sections[1].elements).toHaveLength(1);
  });

  it("retains an empty external Title as informational import provenance", () => {
    const [section] = buildServicePlanSectionsFromImport({
      planLabel: "Sunday Service",
      sections: [{
        sectionName: "Program",
        rows: [{ elementType: "Special Feature", title: "", ledBy: "", note: "Original note" }],
      }],
      teamAssignments: [],
    }, songs, { classifyExternalTitle: true });

    expect(section.elements[0].importAmbiguity).toMatchObject({
      sourceTitle: "",
      sourceElementType: "Special Feature",
      sourceNote: "Original note",
      status: "confirmed",
      reasons: ["The source title is empty."],
      parts: [],
    });
  });

  it("matches a song row against the library and captures ledBy as the assignment", () => {
    const [section] = buildServicePlanSectionsFromImport(data, songs);
    const [matched] = section.elements;
    expect(matched.type).toBe("song");
    expect(matched.songRef).toEqual({
      kind: "library",
      songId: "song-1",
      songName: "Great Are You Lord",
    });
    expect(matched.assignees?.[0].name).toBe("Jane Doe");
    expect(matched.sourceLedByRaw).toBe("Jane Doe");
    expect(richTextToPlainText(matched.title)).toBe("Great Are You Lord");
  });

  it("keeps PDF item wording while matching the extracted song title", () => {
    const pdfData: ServicePlanningImportData = {
      planLabel: "Sunday Service",
      sections: [{
        sectionName: "Worship",
        rows: [
          { elementType: "", title: "Opening Song: How Great Thou Art", songTitle: "How Great Thou Art", ledBy: "" },
          { elementType: "", title: "Song: Great Is Thy Faithfulness", songTitle: "Great Is Thy Faithfulness", ledBy: "" },
          { elementType: "", title: "Appeal Song: I Surrender All", songTitle: "I Surrender All", ledBy: "" },
          { elementType: "", title: "Worship Entrance: Be Thou My Vision", songTitle: "Be Thou My Vision", ledBy: "" },
        ],
      }],
      teamAssignments: [],
    };
    const pdfSongs = [
      { _id: "great-thou-art", name: "How Great Thou Art" },
      { _id: "great-faithfulness", name: "Great Is Thy Faithfulness" },
      { _id: "surrender", name: "I Surrender All" },
      { _id: "be-thou", name: "Be Thou My Vision" },
    ];
    const [pdfSection] = buildServicePlanSectionsFromImport(pdfData, pdfSongs, {
      preserveSourceTitle: true,
    });

    expect(pdfSection.elements.map(({ title }) => richTextToPlainText(title))).toEqual([
      "Opening Song: How Great Thou Art",
      "Song: Great Is Thy Faithfulness",
      "Appeal Song: I Surrender All",
      "Worship Entrance: Be Thou My Vision",
    ]);
    expect(pdfSection.elements.map(({ songRef }) => songRef)).toEqual([
      { kind: "library", songId: "great-thou-art", songName: "How Great Thou Art" },
      { kind: "library", songId: "great-faithfulness", songName: "Great Is Thy Faithfulness" },
      { kind: "library", songId: "surrender", songName: "I Surrender All" },
      { kind: "library", songId: "be-thou", songName: "Be Thou My Vision" },
    ]);
    expect(pdfSection.elements.map(({ sourceContentTitleRaw }) => sourceContentTitleRaw)).toEqual([
      "How Great Thou Art",
      "Great Is Thy Faithfulness",
      "I Surrender All",
      "Be Thou My Vision",
    ]);

    // Other import sources continue to use the existing content-title selection.
    const [ordinarySection] = buildServicePlanSectionsFromImport(pdfData, pdfSongs);
    expect(richTextToPlainText(ordinarySection.elements[0].title)).toBe("How Great Thou Art");
  });

  it("imports multiple Led by names as separate assignees", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Welcome",
            rows: [
              {
                elementType: "Welcome",
                title: "Host team",
                ledBy: "Jamie Rivera, Morgan Lee & Taylor Smith",
              },
            ],
          },
        ],
      },
      songs,
    );

    expect(section.elements[0].assignees?.map(({ name }) => name)).toEqual([
      "Jamie Rivera",
      "Morgan Lee",
      "Taylor Smith",
    ]);
    expect(section.elements[0].sourceLedByRaw).toBe(
      "Jamie Rivera, Morgan Lee & Taylor Smith",
    );
  });

  it("captures an unmatched song as a pending song reference", () => {
    const [section] = buildServicePlanSectionsFromImport(data, songs);
    const [, unmatched] = section.elements;
    expect(unmatched.songRef).toEqual({
      kind: "pending",
      title: "Unmatched New Song",
      lyricsText: "",
    });
  });

  it("takes songs from the source's own markers, not from how rows are worded", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Praise & Prayer",
            rows: [
              {
                elementType: "Welcome Song",
                title: "There's a Welcome Here (C)",
                ledBy: "Praise Team",
                songTitle: "There's a Welcome Here (C)",
              },
              // Reads like a song and isn't one. The plan marks its songs, so
              // this row's wording must not add one.
              {
                elementType: "Call to Praise",
                title: "Call to Praise",
                ledBy: "",
              },
              { elementType: "Appeal Song", title: "Appeal Song", ledBy: "" },
            ],
          },
        ],
      },
      songs,
    );

    expect(section.elements.map((element) => element.type)).toEqual([
      "song",
      "free",
      "free",
    ]);
    // The marker names the song by itself, so the key and the element type
    // printed alongside it stay out of the library lookup.
    expect(section.elements[0].songRef).toEqual({
      kind: "pending",
      title: "There's a Welcome Here",
      lyricsText: "",
      key: "C",
    });
  });

  it("recognizes a keyed song title when its source music marker is missing", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Praise & Worship",
            rows: [
              {
                elementType: "Welcome",
                title: "How Great Is Our God (E)",
                ledBy: "",
              },
              {
                elementType: "Song",
                title: "Marked Song",
                ledBy: "",
                songTitle: "Marked Song",
              },
            ],
          },
        ],
      },
      songs,
    );

    expect(section.elements[0].type).toBe("song");
    expect(section.elements[0].songRef).toEqual({
      kind: "pending",
      title: "How Great Is Our God",
      lyricsText: "",
      key: "E",
    });
  });

  it("classifies external Service Planning Title text without changing other import sources by default", () => {
    const mixed: ServicePlanningImportData = {
      ...data,
      sections: [{ sectionName: "Reading", rows: [{
        elementType: "Reading the Word",
        title: "Psalms 97 (NLT) Jasmine Williams",
        ledBy: "Jeriyah Brown",
      }] }],
    };
    const ordinary = buildServicePlanSectionsFromImport(mixed, songs);
    const external = buildServicePlanSectionsFromImport(mixed, songs, {
      classifyExternalTitle: true,
      knownPeople: ["Jasmine Williams", "Jeriyah Brown"],
    });
    expect(ordinary[0].elements[0].importAmbiguity).toBeUndefined();
    expect(external[0].elements[0].scriptureRef?.book).toBe("Psalms");
    expect(external[0].elements[0].assignees?.map(({ name }) => name)).toEqual([
      "Jeriyah Brown",
      "Jasmine Williams",
    ]);
    expect(external[0].elements[0].importAmbiguity).toMatchObject({ status: "confirmed" });
    expect(external[0].elements[0].importAmbiguity?.parts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "scripture", managed: expect.objectContaining({ kind: "scripture" }) }),
      expect.objectContaining({ kind: "person", value: "Jasmine Williams", managed: expect.objectContaining({ kind: "assignee" }) }),
    ]));
  });

  it("keeps a title-only person out of Led By source provenance", () => {
    const [section] = buildServicePlanSectionsFromImport({
      ...data,
      sections: [{ sectionName: "Reading", rows: [{
        elementType: "Reading",
        title: "Psalms 97 (NLT) Jasmine Williams",
        ledBy: "",
      }] }],
    }, songs, { classifyExternalTitle: true, knownPeople: ["Jasmine Williams"] });

    expect(section.elements[0].sourceLedByRaw).toBeUndefined();
    expect(section.elements[0].assignees).toEqual([
      expect.objectContaining({ name: "Jasmine Williams" }),
    ]);
    expect(section.elements[0].servicePlanningImport?.managedAssignees).toEqual([
      expect.objectContaining({ id: section.elements[0].assignees?.[0].id, fields: ["title"] }),
    ]);
  });

  it("records both source fields when the same person appears in Title and Led By", () => {
    const [section] = buildServicePlanSectionsFromImport({
      ...data,
      sections: [{ sectionName: "Reading", rows: [{
        elementType: "Reading",
        title: "Psalms 97 (NLT) Jasmine Williams",
        ledBy: "Jasmine Williams",
      }] }],
    }, songs, { classifyExternalTitle: true, knownPeople: ["Jasmine Williams"] });

    expect(section.elements[0].sourceLedByRaw).toBe("Jasmine Williams");
    expect(section.elements[0].assignees).toEqual([
      expect.objectContaining({ name: "Jasmine Williams" }),
    ]);
    expect(section.elements[0].servicePlanningImport?.managedAssignees).toEqual([
      expect.objectContaining({ id: section.elements[0].assignees?.[0].id, fields: ["title", "ledBy"] }),
    ]);
  });

  it("keeps uncertain descriptive title text visible as content and reviewable", () => {
    const [section] = buildServicePlanSectionsFromImport({
      ...data,
      sections: [{ sectionName: "Program", rows: [{
        elementType: "Special Feature",
        title: "Skit/Mime – Walking With Jesus",
        ledBy: "",
      }] }],
    }, songs, { classifyExternalTitle: true });

    expect(section.elements[0].resources).toEqual([
      expect.objectContaining({
        type: "text",
        title: "Skit/Mime – Walking With Jesus",
        data: { text: expect.anything() },
      }),
    ]);
    expect(section.elements[0].importAmbiguity?.status).toBe("unresolved");
    expect(richTextToPlainText(getServicePlanResourceText(section.elements[0].resources![0]))).toBe("Skit/Mime – Walking With Jesus");
    expect(section.elements[0].importAmbiguity?.parts[0].managed).toMatchObject({
      kind: "resource",
      id: section.elements[0].resources![0].id,
    });
  });

  it("uses a concise imported title while retaining a long multiline description", () => {
    const description = "Pathfinder Pledge\nI promise to do my best to serve others and follow the Scout Law.\nAdditional service details.";
    const [section] = buildServicePlanSectionsFromImport({
      ...data,
      sections: [{ sectionName: "Program", rows: [{ elementType: "Special Feature", title: description, ledBy: "" }] }],
    }, songs, { classifyExternalTitle: true });

    const resource = section.elements[0].resources![0];
    expect(resource.title).toBe("Pathfinder Pledge");
    expect(richTextToPlainText(getServicePlanResourceText(resource))).toBe(description);
  });

  it("keeps clear links out of the ambiguity prompt while preserving attachment authorization", () => {
    const [section] = buildServicePlanSectionsFromImport({
      ...data,
      sections: [{ sectionName: "Program", rows: [{
        elementType: "Special Feature",
        title: "https://youtu.be/abc?t=45",
        ledBy: "",
      }] }],
    }, songs, { classifyExternalTitle: true });
    const element = section.elements[0];

    expect(element.importAmbiguity).toMatchObject({
      status: "confirmed",
      reasons: [],
      authorizationPending: true,
    });
    expect(element.resources).toBeUndefined();
  });

  it("merges title people with Led By in source order without duplicating names", () => {
    const mixed: ServicePlanningImportData = {
      ...data,
      sections: [{ sectionName: "Teaching & Mission", rows: [{
        elementType: "Sabbath School",
        title: "Sabbath School — Candace Bailey, Oneil Campbell, Jacqueline Mullings",
        ledBy: "Clarence Jones",
      }] }],
    };
    const [section] = buildServicePlanSectionsFromImport(mixed, songs, {
      classifyExternalTitle: true,
      knownPeople: ["Candace Bailey", "Oneil Campbell", "Jacqueline Mullings", "Clarence Jones"],
    });
    expect(section.elements[0].assignees?.map(({ name }) => name)).toEqual([
      "Clarence Jones",
      "Candace Bailey",
      "Oneil Campbell",
      "Jacqueline Mullings",
    ]);
    expect(section.elements[0].sourceLedByRaw).toBe("Clarence Jones");
  });

  it("matches a marked song against the library on the marked title alone", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Congregational Hymn",
            rows: [
              {
                elementType: "Congregational Hymn",
                title: "Great Are You Lord #520 (Bb)",
                ledBy: "",
                songTitle: "Great Are You Lord #520 (Bb)",
              },
            ],
          },
        ],
      },
      songs,
    );

    expect(section.elements[0].songRef).toEqual({
      kind: "library",
      songId: "song-1",
      songName: "Great Are You Lord",
      key: "Bb",
    });
  });

  it("still guesses songs from wording when the source marks none", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Worship",
            rows: [
              { elementType: "Song", title: "Great Are You Lord", ledBy: "" },
            ],
          },
        ],
      },
      songs,
    );

    expect(section.elements[0].type).toBe("song");
  });

  it("leaves a spoken 'Call to Praise' row as a plain item with no song", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Praise & Prayer",
            rows: [
              {
                elementType: "Call to Praise",
                title: "Call to Praise",
                ledBy: "",
              },
            ],
          },
        ],
      },
      songs,
    );

    expect(section.elements[0].type).toBe("free");
    expect(section.elements[0].songRef).toBeUndefined();
  });

  it("leaves non-song rows without a songRef", () => {
    const [, messageSection] = buildServicePlanSectionsFromImport(data, songs);
    expect(messageSection.elements[0].songRef).toBeUndefined();
    expect(messageSection.elements[0].assignees?.[0].name).toBe("Pastor Sam");
  });

  it("keeps imported timing plus shared and team-scoped notes", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Welcome",
            rows: [
              {
                elementType: "Welcome Song",
                title: "There's a Welcome Here",
                ledBy: "Praise Team",
                startTime: "11:11",
                durationMinutes: 1.5,
                note: "Invite everyone to sing.",
                teamNotes: [
                  { teamName: "Media Team", note: "Capture the greetings." },
                  {
                    teamName: "Praise Team",
                    note: "Walk around and greet people.",
                  },
                ],
              },
            ],
          },
        ],
      },
      songs,
    );

    const [element] = section.elements;
    expect(element.startTime).toBe("11:11");
    expect(element.durationMinutes).toBe(1.5);
    expect(element.durationSeconds).toBe(90);
    expect(richTextToPlainText(element.notes)).toBe("Invite everyone to sing.");
    expect(element.notes?.blocks[0].id).toBeTruthy();
    expect(element.servicePlanningImport?.managedNotes).toEqual([
      { id: element.notes!.blocks[0].id, fingerprint: expect.any(String) },
    ]);
    expect(
      element.teamNotes?.map(({ label, note }) => ({
        label,
        note: richTextToPlainText(note),
      })),
    ).toEqual([
      { label: "Media Team", note: "Capture the greetings." },
      { label: "Praise Team", note: "Walk around and greet people." },
    ]);
  });

  it("keeps a multi-line note's line structure as blocks and list items", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Welcome",
            rows: [
              {
                elementType: "Welcome Song",
                title: "There's a Welcome Here",
                ledBy: "Praise Team",
                teamNotes: [
                  {
                    teamName: "Media Team",
                    note: "3 or 4 headsets:\n- Host: Gray\n- Co-Host: Blue",
                  },
                ],
              },
            ],
          },
        ],
      },
      songs,
    );

    // One block per line, so the public view and the editor both render the
    // list the author typed rather than a single run-on paragraph.
    expect(section.elements[0].teamNotes?.[0].note.blocks).toEqual([
      { type: "paragraph", spans: [{ text: "3 or 4 headsets:" }] },
      { type: "list-item", spans: [{ text: "Host: Gray" }] },
      { type: "list-item", spans: [{ text: "Co-Host: Blue" }] },
    ]);
  });

  it("falls back to 'Section' for a blank section name", () => {
    const [sections] = [
      buildServicePlanSectionsFromImport(
        { ...data, sections: [{ sectionName: "", rows: [] }] },
        songs,
      ),
    ];
    expect(sections[0].name).toBe("Section");
  });

  it.each([
    ["Special Music", "Trust and Obey", "Special Music"],
    ["Song", "Trust and Obey", "Trust and Obey"],
    ["Hymn", "Amazing Grace", "Amazing Grace"],
    ["Opening Song", "Trust and Obey", "Opening Song"],
    ["Closing Song", "Trust and Obey", "Closing Song"],
    ["Offering Song", "Trust and Obey", "Offering Song"],
    ["Appeal Song", "Trust and Obey", "Appeal Song"],
  ] as const)(
    "keeps the service moment separate from generic song labels (%s | %s)",
    (elementType, contentTitle, expectedTitle) => {
      const [section] = buildServicePlanSectionsFromImport(
        {
          ...data,
          sections: [
            {
              sectionName: "Music",
              rows: [
                {
                  elementType,
                  title: contentTitle,
                  contentTitle,
                  songTitle: contentTitle,
                  ledBy: "Youth Choir",
                },
              ],
            },
          ],
        },
        [{ _id: "trust", name: "Trust and Obey" }],
      );

      expect(richTextToPlainText(section.elements[0].title)).toBe(
        expectedTitle,
      );
      expect(section.elements[0].sourceContentTitleRaw).toBe(contentTitle);
      expect(section.elements[0].songRef).toBeDefined();
      expect(section.elements[0].assignees?.map(({ name }) => name)).toEqual([
        "Youth Choir",
      ]);
    },
  );

  it("parses scripture from content independently of the service moment", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Message",
            rows: [
              {
                elementType: "Scripture Reading",
                title: "John 3:16-18",
                contentTitle: "John 3:16-18",
                ledBy: "Reader",
              },
            ],
          },
        ],
      },
      [],
    );

    expect(richTextToPlainText(section.elements[0].title)).toBe(
      "Scripture Reading",
    );
    expect(section.elements[0].scriptureRef).toMatchObject({
      book: "John",
      chapter: "3",
      verseRange: "16-18",
    });
  });

  it("stores the captured church default on imported references without a version", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [{
          sectionName: "Message",
          rows: [{
            elementType: "Scripture Reading",
            title: "John 3:16",
            contentTitle: "John 3:16",
            ledBy: "Reader",
          }],
        }],
      },
      [],
      { defaultBibleVersion: "NLT" },
    );

    expect(section.elements[0].scriptureRef).toMatchObject({
      label: "John 3:16 NLT",
      book: "John",
      chapter: "3",
      verseRange: "16",
      version: "NLT",
    });
  });

  it("uses content when Element is blank and falls back to a generic item", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Service",
            rows: [
              { elementType: "", title: "Welcome Video", contentTitle: "Welcome Video", ledBy: "" },
              { elementType: "Item", title: "", ledBy: "" },
            ],
          },
        ],
      },
      [],
    );

    expect(richTextToPlainText(section.elements[0].title)).toBe(
      "Welcome Video",
    );
    expect(richTextToPlainText(section.elements[1].title)).toBe("Item");
  });

  it("keeps explicit timing while using the Element as the title", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Service",
            rows: [
              {
                elementType: "Special Music",
                title: "Trust and Obey",
                contentTitle: "Trust and Obey",
                songTitle: "Trust and Obey",
                ledBy: "Choir A, Choir B",
                startTime: "10:15",
                durationMinutes: 2.5,
              },
            ],
          },
        ],
      },
      [],
    );

    const [element] = section.elements;
    expect(richTextToPlainText(element.title)).toBe("Special Music");
    expect(element.startTime).toBe("10:15");
    expect(element.durationSeconds).toBe(150);
    expect(element.assignees?.map(({ name }) => name)).toEqual([
      "Choir A",
      "Choir B",
    ]);
  });

  it("matches a Planning Center song by content while preserving its key", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Worship",
            rows: [
              {
                elementType: "Song",
                title: "Great Are You Lord â€” Acoustic (G)",
                contentTitle: "Great Are You Lord â€” Acoustic (G)",
                songTitle: "Great Are You Lord",
                ledBy: "Jane Doe",
              },
            ],
          },
        ],
      },
      [{ _id: "song-1", name: "Great Are You Lord" }],
    );

    expect(section.elements[0].songRef).toEqual({
      kind: "library",
      songId: "song-1",
      songName: "Great Are You Lord",
      key: "G",
    });
    expect(richTextToPlainText(section.elements[0].title)).toBe(
      "Great Are You Lord â€” Acoustic (G)",
    );
  });

  it("keeps Planning Center positions as provenance instead of people", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Welcome",
            rows: [
              {
                elementType: "Welcome",
                title: "Welcome",
                ledBy: "Jane Doe, Host",
                ledByAssignments: [
                  { kind: "person", id: "p1", name: "Jane Doe" },
                  { kind: "teamPosition", id: "tp1", name: "Host" },
                ],
              },
            ],
          },
        ],
      },
      [],
    );

    expect(section.elements[0].assignees?.map(({ name }) => name)).toEqual([
      "Jane Doe",
    ]);
    expect(section.elements[0].sourceLedByAssignments).toEqual([
      { kind: "person", id: "p1", name: "Jane Doe" },
      { kind: "teamPosition", id: "tp1", name: "Host" },
    ]);
  });

  it("keeps a TeamPosition-only Led by value through a plan round trip", () => {
    const [section] = buildServicePlanSectionsFromImport(
      {
        ...data,
        sections: [
          {
            sectionName: "Welcome",
            rows: [
              {
                elementType: "Welcome",
                title: "Welcome",
                ledBy: "Host",
                ledByAssignments: [
                  { kind: "teamPosition", id: "tp1", name: "Host" },
                ],
              },
            ],
          },
        ],
      },
      [],
    );

    const [element] = section.elements;
    expect(element.assignees).toBeUndefined();
    expect(element.sourceLedByRaw).toBe("Host");
    expect(element.sourceLedByAssignments).toEqual([
      { kind: "teamPosition", id: "tp1", name: "Host" },
    ]);

    const [roundTrippedRow] = servicePlanToImportData({
      name: "Sunday Gathering",
      sections: [section],
    }).sections[0].rows;
    expect(roundTrippedRow).toMatchObject({
      ledBy: "Host",
      sourceLedByRaw: "Host",
      ledByAssignments: [
        { kind: "teamPosition", id: "tp1", name: "Host" },
      ],
    });
    expect(roundTrippedRow.assigneeNames).toBeUndefined();
  });
});

describe("buildServicePlanSourceImport", () => {
  it("captures provenance for traceability", () => {
    const result = buildServicePlanSourceImport(
      { planLabel: "Sunday, Jan 1", sections: [], teamAssignments: [] },
      "https://services.planningcenteronline.com/plans/123",
    );
    expect(result).toEqual({
      source: "servicePlanning",
      sourceUrl: "https://services.planningcenteronline.com/plans/123",
      loadedAt: expect.any(String),
      planLabel: "Sunday, Jan 1",
    });
  });

  it("records Planning Center PDF paste provenance", () => {
    const result = buildServicePlanSourceImport(
      {
        planLabel: "SMC Worship Experience",
        sections: [],
        teamAssignments: [],
      },
      "",
      "planningCenterPdf",
    );
    expect(result).toEqual({
      source: "planningCenterPdf",
      sourceUrl: "",
      loadedAt: expect.any(String),
      planLabel: "SMC Worship Experience",
    });
  });
});
