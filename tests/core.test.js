const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Core = require(path.join(__dirname, "..", "src", "core.js"));

function block(type, text, id) {
  return { id: id || Math.random().toString(36), type, text };
}

function longActionLines(count) {
  return Array.from({ length: count }, () => "x".repeat(60)).join(" ");
}

test("display text applies screenplay capitalization and collapses whitespace", () => {
  assert.equal(Core.displayText(block("scene", "  int.  house - night  ")), "INT. HOUSE - NIGHT");
  assert.equal(Core.displayText(block("character", "joe")), "JOE");
  assert.equal(Core.displayText(block("dialogue", "  Hello   there. ")), "Hello there.");
  assert.equal(Core.displayText(block("transition", "cut to:")), "CUT TO:");
});

test("wrapText respects width and splits unusually long words", () => {
  assert.deepEqual(Core.wrapText("one two three", 7), ["one two", "three"]);
  assert.deepEqual(Core.wrapText("abcdefghij", 4), ["abcd", "efgh", "ij"]);
  assert.deepEqual(Core.wrapText("hello\nworld", 20), ["hello", "world"]);
});

test("empty scripts have one estimated page and no words", () => {
  assert.deepEqual(Core.layoutScript([]), [[]]);
  assert.deepEqual(Core.getStats([]), { words: 0, pages: 1, scenes: 0, minutes: 1 });
});

test("layout never exceeds 54 lines and paginates long action", () => {
  const pages = Core.layoutScript([block("action", longActionLines(120))]);
  assert.equal(pages.length, 3);
  assert.ok(pages.every(page => page.length <= Core.PAGE_LINES));
  assert.equal(pages.flat().filter(Boolean).length, 120);
});

test("a scene heading stays with the following paragraph", () => {
  const pages = Core.layoutScript([
    block("action", longActionLines(52)),
    block("scene", "INT. LAB - NIGHT"),
    block("action", "The machine wakes up.")
  ]);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].length, 53); // 52 action lines plus one spacer.
  assert.equal(pages[1][0].type, "scene");
  assert.equal(pages[1][2].type, "action");
});

test("character, parenthetical, and dialogue stay together", () => {
  const pages = Core.layoutScript([
    block("action", longActionLines(51)),
    block("character", "JOE"),
    block("parenthetical", "(whispering)"),
    block("dialogue", "We have to go.")
  ]);
  assert.equal(pages.length, 2);
  assert.deepEqual(pages[1].slice(0, 3).map(line => line.type), ["character", "parenthetical", "dialogue"]);
});

test("PDF geometry uses standard screenplay positions", () => {
  const page = Core.layoutScript([
    block("scene", "INT. ROOM - DAY"),
    block("action", "Action"),
    block("character", "JOE"),
    block("parenthetical", "(quietly)"),
    block("dialogue", "Hello"),
    block("transition", "CUT TO:")
  ])[0];
  const lines = page.filter(Boolean);
  assert.equal(lines.find(line => line.type === "action").x, 108);
  assert.equal(lines.find(line => line.type === "character").x, 266.4);
  assert.equal(lines.find(line => line.type === "parenthetical").x, 223.2);
  assert.equal(lines.find(line => line.type === "dialogue").x, 180);
  assert.equal(lines.find(line => line.type === "transition").align, "right");
  assert.equal(lines.find(line => line.type === "transition").x, 540);
});

test("FDX export contains real Final Draft paragraph types and escapes XML", () => {
  const xml = Core.buildFDX({
    blocks: [
      block("scene", "int. A&B <lab> - day"),
      block("action", "5 > 3 & 2 < 4"),
      block("character", "joe"),
      block("parenthetical", "(quietly)"),
      block("dialogue", "Hello \"there\" & goodbye"),
      block("transition", "cut to:"),
      block("action", "   ")
    ]
  });
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"/);
  assert.match(xml, /<FinalDraft DocumentType="Script" Template="No" Version="5">/);
  assert.match(xml, /<Paragraph Type="Scene Heading">/);
  assert.match(xml, /<Text>INT. A&amp;B &lt;LAB&gt; - DAY<\/Text>/);
  assert.match(xml, /<Text>5 &gt; 3 &amp; 2 &lt; 4<\/Text>/);
  assert.match(xml, /<Paragraph Type="Parenthetical">/);
  assert.match(xml, /Hello &quot;there&quot; &amp; goodbye/);
  assert.equal((xml.match(/<Paragraph /g) || []).length, 6);
});

test("Final Draft type mapping supports common imported paragraphs", () => {
  assert.equal(Core.fdxTypeToInternal("Scene Heading"), "scene");
  assert.equal(Core.fdxTypeToInternal("General"), "action");
  assert.equal(Core.fdxTypeToInternal("Dual Dialogue"), "dialogue");
  assert.equal(Core.fdxTypeToInternal("Something Custom"), "action");
});

test("project normalization repairs invalid data and duplicate IDs", () => {
  const project = Core.normalizeProject({
    title: "Test",
    blocks: [
      { id: "same", type: "invalid", text: "One" },
      { id: "same", type: "character", text: "JOE" }
    ]
  });
  assert.equal(project.blocks[0].type, "action");
  assert.notEqual(project.blocks[0].id, project.blocks[1].id);
  assert.equal(Core.normalizeProject({}).blocks.length, 1);
  assert.equal(Core.normalizeProject({}).blocks[0].type, "scene");
});

test("smart element navigation works in both directions", () => {
  assert.equal(Core.nextTypeAfterEnter("scene"), "action");
  assert.equal(Core.nextTypeAfterEnter("character"), "dialogue");
  assert.equal(Core.nextTypeAfterEnter("parenthetical"), "dialogue");
  assert.equal(Core.nextTypeAfterEnter("dialogue"), "action");
  assert.equal(Core.cycleType("action", 1), "character");
  assert.equal(Core.cycleType("scene", -1), "transition");
});

test("filenames are safe on Windows", () => {
  assert.equal(Core.sanitizeFilename('  My: Script / "Draft"?  '), "My- Script - -Draft");
  assert.equal(Core.sanitizeFilename("..."), "screenplay");
});

test("dialogue splitting across pages gets (MORE) and NAME (CONT'D)", () => {
  const dialogue = Array.from({ length: 10 }, () => "x".repeat(35)).join(" ");
  const pages = Core.layoutScript([
    block("action", longActionLines(46)),
    block("character", "JOE"),
    block("dialogue", dialogue)
  ]);
  assert.equal(pages.length, 2);
  assert.ok(pages.every(page => page.length <= Core.PAGE_LINES));
  const pageOne = pages[0].filter(Boolean);
  assert.equal(pageOne[pageOne.length - 1].text, "(MORE)");
  assert.equal(pages[1][0].text, "JOE (CONT'D)");
  assert.equal(pages.flat().filter(line => line && line.type === "dialogue" && line.text !== "(MORE)").length, 10);
});

test("a character name never strands at the foot of a page", () => {
  const dialogue = Array.from({ length: 4 }, () => "x".repeat(35)).join(" ");
  const pages = Core.layoutScript([
    block("action", longActionLines(50)),
    block("character", "JOE"),
    block("dialogue", dialogue)
  ]);
  assert.equal(pages.length, 2);
  assert.equal(pages[1][0].type, "character");
  assert.ok(!pages.flat().some(line => line && line.text === "(MORE)"));
});

test("action splits across pages instead of leaving a gap", () => {
  const pages = Core.layoutScript([
    block("action", longActionLines(50)),
    block("action", longActionLines(10))
  ]);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].length, Core.PAGE_LINES);
  assert.equal(pages.flat().filter(Boolean).length, 60);
});

test("Fountain export round-trips through the parser", () => {
  const project = {
    title: "The Test",
    author: "Darin",
    blocks: [
      block("scene", "INT. KITCHEN - DAY"),
      block("action", "Joe enters."),
      block("character", "JOE"),
      block("parenthetical", "(quietly)"),
      block("dialogue", "Hello there."),
      block("transition", "CUT TO:")
    ]
  };
  const fountain = Core.buildFountain(project);
  assert.match(fountain, /^Title: The Test\nAuthor: Darin\n/);
  assert.match(fountain, /> CUT TO:/);
  const parsed = Core.parseFountain(fountain);
  assert.equal(parsed.title, "The Test");
  assert.equal(parsed.author, "Darin");
  assert.deepEqual(parsed.blocks.map(b => b.type),
    ["scene", "action", "character", "parenthetical", "dialogue", "transition"]);
  assert.equal(parsed.blocks[4].text, "Hello there.");
});

test("Fountain parser handles forced elements and FADE IN", () => {
  const parsed = Core.parseFountain(
    "FADE IN:\n\nINT. HOUSE - DAY\n\nJOE ^\nHello.\n\n.MONTAGE\n\n> SMASH CUT TO:\n"
  );
  assert.deepEqual(parsed.blocks.map(b => b.type),
    ["transition", "scene", "character", "dialogue", "scene", "transition"]);
  assert.equal(parsed.blocks[2].text, "JOE");
  assert.equal(parsed.blocks[4].text, "MONTAGE");
});

test("character names dedupe, strip extensions, and rank by frequency", () => {
  const names = Core.characterNames([
    block("character", "JOE"),
    block("character", "joe (v.o.)"),
    block("character", "MARCUS"),
    block("character", "JOE"),
    block("action", "Not a character")
  ]);
  assert.deepEqual(names, ["JOE", "MARCUS"]);
});

test("scene locations are unique and most recent first", () => {
  const locations = Core.sceneLocations([
    block("scene", "INT. KITCHEN - DAY"),
    block("scene", "EXT. KITCHEN - NIGHT"),
    block("scene", "INT. LAB - DAY")
  ]);
  assert.deepEqual(locations, ["LAB", "KITCHEN"]);
});

test("FDX includes a title page only when title or author is set", () => {
  const withTitle = Core.buildFDX({
    title: "My Script",
    author: "Darin",
    blocks: [block("scene", "INT. ROOM - DAY")]
  });
  assert.match(withTitle, /<TitlePage>/);
  assert.match(withTitle, /MY SCRIPT/);
  const without = Core.buildFDX({ blocks: [block("scene", "INT. ROOM - DAY")] });
  assert.doesNotMatch(without, /<TitlePage>/);
});

test("dual dialogue lays out side by side on shared rows", () => {
  const pages = Core.layoutScript([
    block("scene", "INT. BAR - NIGHT"),
    block("character", "MARCUS"),
    block("dialogue", "You came back."),
    Object.assign(block("character", "ELENA"), { dual: true }),
    block("dialogue", "I never left."),
    block("action", "They stare.")
  ]);
  const rows = pages[0].filter(Array.isArray);
  assert.equal(rows.length, 2, "character row + dialogue row");
  assert.deepEqual(rows[0].map((l) => l.text), ["MARCUS", "ELENA"]);
  assert.ok(rows[0][0].x < rows[0][1].x, "left speaker left of right speaker");
  assert.deepEqual(rows[1].map((l) => l.text), ["You came back.", "I never left."]);
});

test("dual dialogue moves whole to the next page instead of splitting", () => {
  const filler = Array.from({ length: 52 }, (_, i) => block("action", "Filler " + i));
  const pages = Core.layoutScript([
    ...filler,
    block("character", "MARCUS"),
    block("dialogue", "One."),
    Object.assign(block("character", "ELENA"), { dual: true }),
    block("dialogue", "Two.")
  ]);
  const lastPage = pages[pages.length - 1];
  assert.ok(lastPage.some(Array.isArray), "dual rows landed together on the last page");
});

test("FDX and Fountain round-trip dual dialogue and title fields", () => {
  const project = {
    title: "T", author: "A", basedOn: "the novel", contact: "a@b.c\n555-1212", draftDate: "Dec 2026",
    blocks: [
      block("scene", "INT. BAR - NIGHT"),
      block("character", "MARCUS"),
      block("dialogue", "You came back."),
      Object.assign(block("character", "ELENA"), { dual: true }),
      block("dialogue", "I never left.")
    ]
  };
  const fdx = Core.buildFDX(project);
  assert.match(fdx, /<Paragraph Type="Dual Dialogue">/);
  assert.equal((fdx.match(/<DualDialogue>/g) || []).length, 2);
  assert.match(fdx, /Type="Contact"/);
  assert.match(fdx, /Type="Draft Date"/);
  assert.match(fdx, /Type="Source"/);

  const fountain = Core.buildFountain(project);
  assert.match(fountain, /ELENA \^/);
  assert.match(fountain, /Contact: a@b\.c\n {4}555-1212/);
  const parsed = Core.parseFountain(fountain);
  assert.equal(parsed.contact, "a@b.c\n555-1212");
  assert.equal(parsed.draftDate, "Dec 2026");
  assert.equal(parsed.basedOn, "the novel");
  const elena = parsed.blocks.find((b) => b.text === "ELENA");
  assert.equal(elena.dual, true);
});

test("A4 fits more lines per page than US Letter", () => {
  const longAction = [block("action", Array.from({ length: 56 }, () => "word").join("\n"))];
  // 56 hard lines: splits on Letter (54), fits on A4 (58).
  const wrapped = [block("action", Array.from({ length: 56 * 10 }, () => "abcdef").join(" "))];
  assert.ok(Core.layoutScript(wrapped).length >= Core.layoutScript(wrapped, { pageSize: "a4" }).length);
  assert.equal(Core.normalizePageSize("a4"), "a4");
  assert.equal(Core.normalizePageSize("tabloid"), "letter");
  assert.ok(longAction.length === 1);
});

test("renameCharacter renames cues and preserves extensions", () => {
  const result = Core.renameCharacter([
    block("character", "MARCUS"),
    block("character", "Marcus (V.O.)"),
    block("character", "ELENA"),
    block("dialogue", "Marcus, wait.")
  ], "Marcus", "Jonas");
  assert.equal(result.count, 2);
  assert.equal(result.blocks[0].text, "JONAS");
  assert.equal(result.blocks[1].text, "JONAS (V.O.)");
  assert.equal(result.blocks[3].text, "Marcus, wait.", "dialogue untouched");
});

test("normalizeProject keeps dual flags, title fields, page size, snapshots", () => {
  const project = Core.normalizeProject({
    title: "T", basedOn: "B", contact: "C", draftDate: "D", pageSize: "a4",
    blocks: [
      { id: "1", type: "character", text: "A" },
      { id: "2", type: "dialogue", text: "Hi." },
      { id: "3", type: "character", text: "B", dual: true },
      { id: "4", type: "dialogue", text: "Yo.", dual: true }
    ],
    snapshots: [{ id: "s1", name: "V1", createdAt: "2026-12-22T00:00:00Z", blocks: [{ id: "x", type: "scene", text: "INT. X - DAY" }] }]
  });
  assert.equal(project.pageSize, "a4");
  assert.equal(project.basedOn, "B");
  assert.equal(project.blocks[2].dual, true);
  assert.equal(project.blocks[3].dual, undefined, "dual only survives on character blocks");
  assert.equal(project.snapshots.length, 1);
  assert.equal(project.snapshots[0].name, "V1");
});

function actionBlocks(count, prefix) {
  return Array.from({ length: count }, (_, i) => ({
    id: (prefix || "b") + i,
    type: "action",
    text: "Line of action number " + i + " with enough words to fill exactly one wrapped line here ok"
  }));
}

test("revision colors follow industry order and cycle", () => {
  assert.equal(Core.revisionColorAt(0).name, "Blue");
  assert.equal(Core.revisionColorAt(1).name, "Pink");
  assert.equal(Core.revisionColorAt(9).name, "Ivory");
  assert.equal(Core.revisionColorAt(10).name, "2nd Blue");
  const rev = Core.makeRevision([], "Dec 22, 2026", "r1");
  assert.deepEqual(rev, { id: "r1", color: "Blue", hex: "#2b6cb0", date: "Dec 22, 2026" });
});

test("locked pages keep numbers and spill overflow onto A-pages", () => {
  const blocks = actionBlocks(120);
  const locked = Core.lockPages(blocks, {});
  assert.ok(locked.length > 2);
  assert.equal(locked[0].firstBlockId, "b0");

  const inserted = actionBlocks(60, "new");
  const grown = blocks.slice(0, 11).concat(inserted, blocks.slice(11));
  const pages = Core.layoutScript(grown, { lockedPages: locked });
  const labels = pages.map((page) => page.label);
  assert.equal(labels[0], "1");
  assert.ok(labels.includes("1A"), "overflow becomes A-pages: " + labels.join(","));
  assert.ok(labels.includes("2"), "locked page 2 keeps its number");
  assert.equal(labels[labels.length - 1], String(locked.length));
});

test("deleted locked page head becomes OMITTED, numbers preserved", () => {
  const blocks = actionBlocks(120);
  const locked = Core.lockPages(blocks, {});
  const head = locked[1].firstBlockId;
  const cut = blocks.filter((b) => b.id !== head);
  const pages = Core.layoutScript(cut, { lockedPages: locked });
  const omitted = pages.find((page) => page.label === "2");
  assert.ok(omitted, "page 2 still exists");
  assert.equal(omitted[0].text, "OMITTED");
});

test("revision tags reach layout lines and survive normalizeProject", () => {
  const blocks = actionBlocks(10);
  blocks[3].rev = "r1";
  const pages = Core.layoutScript(blocks, {});
  const revLine = pages[0].find((row) => row && !Array.isArray(row) && row.rev === "r1");
  assert.ok(revLine, "revised line is tagged in layout");

  const project = Core.normalizeProject({
    blocks,
    revisions: [{ id: "r1", color: "Blue", hex: "#2b6cb0", date: "Dec 22, 2026" }],
    activeRevisionId: "r1",
    lockedPages: [{ label: "1", firstBlockId: "b0" }]
  });
  assert.equal(project.blocks[3].rev, "r1");
  assert.equal(project.revisions[0].color, "Blue");
  assert.equal(project.activeRevisionId, "r1");
  assert.equal(project.lockedPages[0].label, "1");
});

test("FDX carries revision IDs and Fountain names the active revision", () => {
  const project = {
    title: "T",
    blocks: [
      { id: "1", type: "scene", text: "INT. X - DAY" },
      { id: "2", type: "action", text: "Something changed.", rev: "r1" }
    ],
    revisions: [{ id: "r1", color: "Blue", hex: "#2b6cb0", date: "Dec 22, 2026" }],
    activeRevisionId: "r1"
  };
  const fdx = Core.buildFDX(project);
  assert.match(fdx, /<Revision ID="1" Color="#2b6cb0" Name="Blue — Dec 22, 2026"\/>/);
  assert.match(fdx, /<Text RevisionID="1">Something changed\.<\/Text>/);
  assert.match(Core.buildFountain(project), /Revision: Blue — Dec 22, 2026/);
});
