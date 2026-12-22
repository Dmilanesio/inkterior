(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.DraftlightCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VERSION = 1;
  const PAGE_LINES = 54;

  // Page geometry in PDF points. Lines assumes 12 pt Courier with one
  // inch top and bottom margins.
  const PAGE_SIZES = Object.freeze({
    letter: Object.freeze({ label: "US Letter", width: 612, height: 792, lines: 54 }),
    a4: Object.freeze({ label: "A4", width: 595.28, height: 841.89, lines: 58 })
  });

  function normalizePageSize(value) {
    return value === "a4" ? "a4" : "letter";
  }
  const ELEMENT_ORDER = ["scene", "action", "character", "parenthetical", "dialogue", "transition"];

  const ELEMENTS = Object.freeze({
    scene: Object.freeze({ label: "Scene Heading", shortLabel: "Scene", fdx: "Scene Heading", placeholder: "INT. LOCATION - DAY", next: "action", upper: true }),
    action: Object.freeze({ label: "Action", shortLabel: "Action", fdx: "Action", placeholder: "Describe what we see and hear…", next: "action", upper: false }),
    character: Object.freeze({ label: "Character", shortLabel: "Character", fdx: "Character", placeholder: "CHARACTER NAME", next: "dialogue", upper: true }),
    parenthetical: Object.freeze({ label: "Parenthetical", shortLabel: "Parenthetical", fdx: "Parenthetical", placeholder: "(quietly)", next: "dialogue", upper: false }),
    dialogue: Object.freeze({ label: "Dialogue", shortLabel: "Dialogue", fdx: "Dialogue", placeholder: "Write dialogue…", next: "action", upper: false }),
    transition: Object.freeze({ label: "Transition", shortLabel: "Transition", fdx: "Transition", placeholder: "CUT TO:", next: "scene", upper: true })
  });

  // PDF geometry is measured in PDF points on US Letter paper (612 × 792 pt).
  const PDF_X = Object.freeze({
    scene: 108,        // 1.5 inches
    action: 108,       // 1.5 inches
    character: 266.4,  // 3.7 inches
    parenthetical: 223.2, // 3.1 inches
    dialogue: 180,     // 2.5 inches
    transition: 540    // Right edge: 7.5 inches
  });

  // Dual dialogue: two speakers side by side. The second character block
  // carries dual:true and pairs with the character group before it.
  const DUAL_X = Object.freeze({
    left: Object.freeze({ character: 180, parenthetical: 144, dialogue: 108 }),
    right: Object.freeze({ character: 396, parenthetical: 360, dialogue: 324 })
  });
  const DUAL_WRAP = 24;

  // Production revision colors, in industry order. The first revision
  // after the white draft is blue, then pink, yellow, green, and so on;
  // after ivory the cycle repeats as "2nd Blue", "2nd Pink", ...
  const REVISION_COLORS = Object.freeze([
    Object.freeze({ name: "Blue", hex: "#2b6cb0" }),
    Object.freeze({ name: "Pink", hex: "#d53f8c" }),
    Object.freeze({ name: "Yellow", hex: "#b7791f" }),
    Object.freeze({ name: "Green", hex: "#276749" }),
    Object.freeze({ name: "Goldenrod", hex: "#975a16" }),
    Object.freeze({ name: "Buff", hex: "#9c6b30" }),
    Object.freeze({ name: "Salmon", hex: "#c05621" }),
    Object.freeze({ name: "Cherry", hex: "#9b2c2c" }),
    Object.freeze({ name: "Tan", hex: "#7b5e3a" }),
    Object.freeze({ name: "Ivory", hex: "#8a7d5a" })
  ]);

  function revisionColorAt(index) {
    const i = Math.max(0, Math.floor(index) || 0);
    const base = REVISION_COLORS[i % REVISION_COLORS.length];
    const cycle = Math.floor(i / REVISION_COLORS.length);
    const prefix = cycle === 0 ? "" : cycle === 1 ? "2nd " : cycle === 2 ? "3rd " : (cycle + 1) + "th ";
    return { name: prefix + base.name, hex: base.hex };
  }

  // Creates the next revision set. dateLabel is a display string the
  // caller formats (core stays locale-free).
  function makeRevision(existing, dateLabel, id) {
    const list = Array.isArray(existing) ? existing : [];
    const color = revisionColorAt(list.length);
    return {
      id: id != null ? String(id) : "rev-" + (list.length + 1),
      color: color.name,
      hex: color.hex,
      date: String(dateLabel || "")
    };
  }

  function normalizeRevisions(raw) {
    return (Array.isArray(raw) ? raw : []).filter(function (rev) {
      return rev && typeof rev === "object" && rev.id != null;
    }).map(function (rev, index) {
      const fallback = revisionColorAt(index);
      return {
        id: String(rev.id),
        color: String(rev.color || fallback.name).slice(0, 60),
        hex: /^#[0-9a-fA-F]{6}$/.test(String(rev.hex || "")) ? String(rev.hex) : fallback.hex,
        date: String(rev.date || "").slice(0, 60)
      };
    }).slice(0, 100);
  }

  function normalizeLockedPages(raw) {
    if (!Array.isArray(raw) || !raw.length) return null;
    const pages = raw.filter(function (page) {
      return page && typeof page === "object" && page.firstBlockId != null;
    }).map(function (page, index) {
      return {
        label: String(page.label || (index + 1)).slice(0, 12),
        firstBlockId: String(page.firstBlockId)
      };
    });
    return pages.length ? pages : null;
  }

  function revisionByID(revisions, id) {
    return (Array.isArray(revisions) ? revisions : []).find(function (rev) {
      return rev && String(rev.id) === String(id);
    }) || null;
  }

  const WRAP_WIDTH = Object.freeze({
    scene: 60,
    action: 60,
    character: 35,
    parenthetical: 30,
    dialogue: 35,
    transition: 30
  });

  function normalizeType(type) {
    return Object.prototype.hasOwnProperty.call(ELEMENTS, type) ? type : "action";
  }

  function cleanExportText(value) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  }

  function displayText(block) {
    const type = normalizeType(block && block.type);
    const text = cleanExportText(block && block.text);
    return ELEMENTS[type].upper ? text.toUpperCase() : text;
  }

  function wrapText(value, width) {
    const text = String(value == null ? "" : value).replace(/\r/g, "");
    const lines = [];
    const paragraphs = text.split("\n");

    paragraphs.forEach(function (paragraph) {
      const words = paragraph.trim().split(/\s+/).filter(Boolean);
      if (!words.length) {
        if (paragraph === "") lines.push("");
        return;
      }

      let line = "";
      words.forEach(function (originalWord) {
        let word = originalWord;
        while (word.length > width) {
          if (line) {
            lines.push(line);
            line = "";
          }
          lines.push(word.slice(0, width));
          word = word.slice(width);
        }

        if (!word) return;
        if (!line) {
          line = word;
        } else if (line.length + 1 + word.length <= width) {
          line += " " + word;
        } else {
          lines.push(line);
          line = word;
        }
      });

      if (line) lines.push(line);
    });

    return lines.length ? lines : [""];
  }

  function makeLine(item, text, xOverride) {
    return {
      text: text,
      type: item.type,
      x: xOverride != null ? xOverride : PDF_X[item.type],
      align: item.type === "transition" ? "right" : "left",
      bold: item.type === "scene",
      blockId: item.id || "",
      rev: item.rev || null
    };
  }

  function buildLayoutItems(blocks, pageWidth) {
    return (Array.isArray(blocks) ? blocks : []).map(function (block) {
      const type = normalizeType(block && block.type);
      return {
        id: block && block.id ? String(block.id) : "",
        type: type,
        dual: type === "character" && Boolean(block && block.dual),
        rev: block && block.rev != null ? String(block.rev) : null,
        text: displayText(block),
        lines: wrapText(displayText(block), WRAP_WIDTH[type]),
        keepWithNext: type === "scene" || type === "character" || type === "parenthetical",
        spaceAfter: type === "character" || type === "parenthetical" ? 0 : 1,
        x: type === "transition" && pageWidth ? pageWidth - 72 : PDF_X[type]
      };
    }).filter(function (item) {
      return item.text.length > 0;
    });
  }

  // Finds dual-dialogue groups in a block list. A group is a character
  // block plus its parenthetical/dialogue blocks, immediately followed by
  // a second character block flagged dual plus its own speech blocks.
  // Returns groups as index ranges into the given array.
  function dualGroups(blocks) {
    const list = Array.isArray(blocks) ? blocks : [];
    const groups = [];
    let index = 0;
    while (index < list.length) {
      const type = normalizeType(list[index] && list[index].type);
      if (type !== "character" || (list[index] && list[index].dual)) { index += 1; continue; }
      let cursor = index + 1;
      while (cursor < list.length && ["parenthetical", "dialogue"].indexOf(normalizeType(list[cursor] && list[cursor].type)) >= 0) cursor += 1;
      const second = list[cursor];
      if (second && normalizeType(second.type) === "character" && second.dual) {
        let end = cursor + 1;
        while (end < list.length && ["parenthetical", "dialogue"].indexOf(normalizeType(list[end] && list[end].type)) >= 0) end += 1;
        groups.push({ start: index, split: cursor, end: end });
        index = end;
      } else {
        index = cursor;
      }
    }
    return groups;
  }

  // Map of block id -> "left" | "right" for blocks inside a dual group.
  function dualColumns(blocks) {
    const columns = {};
    dualGroups(blocks).forEach(function (group) {
      for (let i = group.start; i < group.split; i += 1) {
        if (blocks[i] && blocks[i].id) columns[String(blocks[i].id)] = "left";
      }
      for (let i = group.split; i < group.end; i += 1) {
        if (blocks[i] && blocks[i].id) columns[String(blocks[i].id)] = "right";
      }
    });
    return columns;
  }

  function dualColumnLines(items, side) {
    const lines = [];
    items.forEach(function (item) {
      const x = DUAL_X[side][item.type] != null ? DUAL_X[side][item.type] : PDF_X[item.type];
      wrapText(item.text, DUAL_WRAP).forEach(function (text) {
        lines.push(makeLine(item, text, x));
      });
    });
    return lines;
  }

  function lookaheadLines(items, index) {
    let count = 0;
    let cursor = index + 1;

    while (cursor < items.length && count < PAGE_LINES) {
      const item = items[cursor];
      if (item.keepWithNext) {
        count += item.lines.length;
        cursor += 1;
      } else {
        // Dialogue needs room to start: two lines plus a (MORE) marker
        // if it will split, so a character name never strands alone at
        // the foot of a page.
        count += item.type === "dialogue"
          ? Math.min(3, item.lines.length)
          : Math.min(1, item.lines.length);
        break;
      }
    }

    return Math.min(count, PAGE_LINES);
  }

  function layoutScript(blocks, options) {
    const pageSize = PAGE_SIZES[normalizePageSize(options && options.pageSize)];
    const pageLines = pageSize.lines;
    const items = buildLayoutItems(blocks, pageSize.width);
    if (!items.length) return [[]];

    // Collapse dual-dialogue groups into single units. A page entry is a
    // line object, null for a blank line, or an array of two line objects
    // sharing one row (a dual-dialogue row).
    const units = [];
    const groups = dualGroups(items);
    const groupByStart = {};
    groups.forEach(function (group) { groupByStart[group.start] = group; });
    for (let i = 0; i < items.length;) {
      const group = groupByStart[i];
      if (group) {
        units.push({
          dual: true,
          left: dualColumnLines(items.slice(group.start, group.split), "left"),
          right: dualColumnLines(items.slice(group.split, group.end), "right"),
          items: items.slice(group.start, group.end)
        });
        i = group.end;
      } else {
        units.push({ dual: false, item: items[i] });
        i += 1;
      }
    }

    const pages = [];
    let current = [];
    let lastCharacter = "";

    function startNewPage() {
      pages.push(current);
      current = [];
    }

    function appendLines(item, lines) {
      lines.forEach(function (text) {
        current.push(makeLine(item, text, item.x));
      });
    }

    function moreLine() {
      return { text: "(MORE)", type: "dialogue", x: PDF_X.character, align: "left", bold: false };
    }

    function continuedLine() {
      return { text: lastCharacter + " (CONT'D)", type: "character", x: PDF_X.character, align: "left", bold: false };
    }

    // Action and dialogue split across pages instead of jumping whole to
    // the next page. Dialogue splits carry (MORE) at the foot of one page
    // and NAME (CONT'D) at the head of the next, and at least two lines
    // stay on each side of a break.
    function placeSplittable(item) {
      const total = item.lines.length;
      const marked = item.type === "dialogue" && lastCharacter.length > 0;
      let offset = 0;

      while (offset < total) {
        const remaining = total - offset;
        const space = pageLines - current.length;
        if (remaining <= space) {
          appendLines(item, item.lines.slice(offset));
          offset = total;
          break;
        }

        let take = space - (marked ? 1 : 0);
        if (remaining - take < 2) take = remaining - 2;
        if (take < 2) {
          if (current.length) {
            startNewPage();
            continue;
          }
          take = Math.max(1, space - (marked ? 1 : 0));
        }

        appendLines(item, item.lines.slice(offset, offset + take));
        offset += take;
        if (marked) current.push(moreLine());
        startNewPage();
        if (marked) current.push(continuedLine());
      }
    }

    function placeItem(item, index) {
      if (item.type === "scene") lastCharacter = "";
      if (item.type === "character") lastCharacter = item.text;

      if (item.keepWithNext || item.type === "transition") {
        const keep = item.keepWithNext ? lookaheadLines(items, index) : 0;
        const needed = item.lines.length + keep;
        if (current.length && (current.length + needed > pageLines || current.length + item.lines.length > pageLines)) {
          startNewPage();
        }
        if (item.lines.length > pageLines - current.length) startNewPage();
        appendLines(item, item.lines);
      } else {
        placeSplittable(item);
      }

      if (item.spaceAfter && current.length < pageLines) {
        const spacing = Math.min(item.spaceAfter, pageLines - current.length);
        for (let i = 0; i < spacing; i += 1) current.push(null);
      }
    }

    function placeUnit(unit) {
      if (!unit.dual) {
        placeItem(unit.item, items.indexOf(unit.item));
        return;
      }
      const height = Math.max(unit.left.length, unit.right.length);
      if (height > pageLines) {
        // Taller than a page: fall back to ordinary sequential layout
        // rather than splitting columns mid-speech.
        unit.items.forEach(function (item) { placeItem(item, items.indexOf(item)); });
        return;
      }
      if (current.length && current.length + height > pageLines) startNewPage();
      for (let row = 0; row < height; row += 1) {
        const pair = [];
        if (unit.left[row]) pair.push(unit.left[row]);
        if (unit.right[row]) pair.push(unit.right[row]);
        current.push(pair);
      }
      lastCharacter = "";
      if (current.length < pageLines) current.push(null);
    }

    // Lays out a run of units into fresh pages (used per locked segment
    // and for the whole script when pages are not locked).
    function layoutUnits(run) {
      const savedPages = pages.length;
      const savedCurrent = current;
      current = [];
      lastCharacter = "";
      run.forEach(placeUnit);
      if (current.length || pages.length === savedPages) pages.push(current);
      const laid = pages.splice(savedPages);
      current = savedCurrent;
      return laid;
    }

    const locked = normalizeLockedPages(options && options.lockedPages);
    if (!locked) {
      const laid = layoutUnits(units);
      laid.forEach(function (page, index) { page.label = String(index + 1); });
      return laid;
    }

    // Locked pages: each locked page keeps its number. Content is
    // segmented by the block that headed each locked page; a segment
    // that outgrows its page spills onto A-pages (12A, 12B), and a
    // locked page whose heading block was deleted becomes OMITTED.
    const unitIndexByBlock = {};
    units.forEach(function (unit, unitIndex) {
      const members = unit.dual ? unit.items : [unit.item];
      members.forEach(function (item) {
        if (item.id && unitIndexByBlock[item.id] == null) unitIndexByBlock[item.id] = unitIndex;
      });
    });

    const anchors = locked.map(function (page) {
      return { label: page.label, unit: unitIndexByBlock[page.firstBlockId] };
    });

    const result = [];
    let cursor = 0;
    anchors.forEach(function (anchor, anchorIndex) {
      if (anchor.unit == null || anchor.unit < cursor) {
        const omitted = [{ text: "OMITTED", type: "action", x: PDF_X.action, align: "left", bold: false, blockId: "", rev: null }];
        omitted.label = anchor.label;
        result.push(omitted);
        return;
      }
      // Content before the first anchor (new material added at the very
      // top) belongs to the first locked page.
      const start = anchorIndex === 0 ? 0 : anchor.unit;
      let end = units.length;
      for (let next = anchorIndex + 1; next < anchors.length; next += 1) {
        if (anchors[next].unit != null && anchors[next].unit >= anchor.unit) {
          end = anchors[next].unit;
          break;
        }
      }
      const segment = units.slice(start, end);
      cursor = end;
      if (!segment.length) {
        const omitted = [{ text: "OMITTED", type: "action", x: PDF_X.action, align: "left", bold: false, blockId: "", rev: null }];
        omitted.label = anchor.label;
        result.push(omitted);
        return;
      }
      const laid = layoutUnits(segment);
      laid.forEach(function (page, pageIndex) {
        page.label = pageIndex === 0
          ? anchor.label
          : anchor.label + String.fromCharCode(64 + pageIndex);
        result.push(page);
      });
    });

    return result.length ? result : [[]];
  }

  // Snapshots current pagination as locked pages: the block heading
  // each page, with its page number as the permanent label.
  function lockPages(blocks, options) {
    const pages = layoutScript(blocks, { pageSize: options && options.pageSize });
    return pages.map(function (page, index) {
      let firstBlockId = "";
      for (const row of page) {
        if (!row) continue;
        const entry = Array.isArray(row) ? row[0] : row;
        if (entry && entry.blockId) { firstBlockId = entry.blockId; break; }
      }
      return { label: String(index + 1), firstBlockId: firstBlockId };
    }).filter(function (page) { return page.firstBlockId; });
  }

  function getStats(blocks, options) {
    const validBlocks = Array.isArray(blocks) ? blocks : [];
    const words = validBlocks.reduce(function (total, block) {
      const text = cleanExportText(block && block.text);
      return total + (text ? text.split(/\s+/).length : 0);
    }, 0);
    const pages = layoutScript(validBlocks, options).length;
    const scenes = validBlocks.filter(function (block) {
      return normalizeType(block && block.type) === "scene" && cleanExportText(block && block.text);
    }).length;

    return {
      words: words,
      pages: pages,
      scenes: scenes,
      minutes: pages
    };
  }

  function escapeXML(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function fdxParagraph(block, indent, revisionIDs) {
    const type = normalizeType(block.type);
    const revAttr = block.rev != null && revisionIDs && revisionIDs[String(block.rev)] != null
      ? ' RevisionID="' + revisionIDs[String(block.rev)] + '"'
      : "";
    return indent + '<Paragraph Type="' + escapeXML(ELEMENTS[type].fdx) + '">\n' +
      indent + "  <Text" + revAttr + ">" + escapeXML(displayText(block)) + "</Text>\n" +
      indent + "</Paragraph>";
  }

  function buildFDX(project) {
    const blocks = (project && Array.isArray(project.blocks) ? project.blocks : [])
      .filter(function (block) { return cleanExportText(block && block.text).length > 0; });
    const groups = dualGroups(blocks);
    const groupByStart = {};
    groups.forEach(function (group) { groupByStart[group.start] = group; });

    const revisions = normalizeRevisions(project && project.revisions);
    const revisionIDs = {};
    revisions.forEach(function (rev, index) { revisionIDs[rev.id] = index + 1; });

    const paragraphs = [];
    for (let i = 0; i < blocks.length;) {
      const group = groupByStart[i];
      if (group) {
        const left = blocks.slice(group.start, group.split)
          .map(function (block) { return fdxParagraph(block, "        ", revisionIDs); }).join("\n");
        const right = blocks.slice(group.split, group.end)
          .map(function (block) { return fdxParagraph(block, "        ", revisionIDs); }).join("\n");
        paragraphs.push(
          '    <Paragraph Type="Dual Dialogue">\n' +
          "      <DualDialogue>\n" + left + "\n      </DualDialogue>\n" +
          "      <DualDialogue>\n" + right + "\n      </DualDialogue>\n" +
          "    </Paragraph>"
        );
        i = group.end;
      } else {
        paragraphs.push(fdxParagraph(blocks[i], "    ", revisionIDs));
        i += 1;
      }
    }

    const title = cleanExportText(project && project.title);
    const author = cleanExportText(project && project.author);
    const basedOn = cleanExportText(project && project.basedOn);
    const contact = String((project && project.contact) || "").trim();
    const draftDate = cleanExportText(project && project.draftDate);
    let titlePage = "";
    if (title || author || basedOn || contact || draftDate) {
      const titleParagraphs = [];
      function titleParagraph(type, text, alignment) {
        titleParagraphs.push('      <Paragraph Alignment="' + alignment + '" Type="' + type + '">\n' +
          "        <Text>" + escapeXML(text) + "</Text>\n" +
          "      </Paragraph>");
      }
      if (title) titleParagraph("Title", title.toUpperCase(), "Center");
      if (author) {
        titleParagraph("Credit", "Written by", "Center");
        titleParagraph("Author", author, "Center");
      }
      if (basedOn) titleParagraph("Source", basedOn, "Center");
      if (contact) {
        contact.split("\n").forEach(function (line) {
          if (line.trim()) titleParagraph("Contact", line.trim(), "Left");
        });
      }
      if (draftDate) titleParagraph("Draft Date", draftDate, "Right");
      titlePage = "  <TitlePage>\n" +
        "    <Content>\n" +
        titleParagraphs.join("\n") + "\n" +
        "    </Content>\n" +
        "  </TitlePage>\n";
    }

    let revisionsXML = "";
    if (revisions.length) {
      revisionsXML = "  <Revisions>\n" + revisions.map(function (rev, index) {
        return '    <Revision ID="' + (index + 1) + '" Color="' + escapeXML(rev.hex) + '"' +
          ' Name="' + escapeXML(rev.color + (rev.date ? " — " + rev.date : "")) + '"/>';
      }).join("\n") + "\n  </Revisions>\n";
    }

    return '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' +
      '<FinalDraft DocumentType="Script" Template="No" Version="5">\n' +
      revisionsXML +
      titlePage +
      "  <Content>\n" +
      (paragraphs.length ? paragraphs.join("\n") + "\n" : "") +
      "  </Content>\n" +
      "</FinalDraft>\n";
  }

  function fdxTypeToInternal(type) {
    const value = String(type || "").trim().toLowerCase();
    const mapping = {
      "scene heading": "scene",
      "scene": "scene",
      "action": "action",
      "general": "action",
      "text": "action",
      "shot": "action",
      "character": "character",
      "parenthetical": "parenthetical",
      "dialogue": "dialogue",
      "dual dialogue": "dialogue",
      "transition": "transition",
      "lyrics": "dialogue"
    };
    return mapping[value] || "action";
  }

  function nextTypeAfterEnter(type) {
    return ELEMENTS[normalizeType(type)].next;
  }

  function cycleType(type, direction) {
    const current = normalizeType(type);
    const index = ELEMENT_ORDER.indexOf(current);
    const delta = direction < 0 ? -1 : 1;
    return ELEMENT_ORDER[(index + delta + ELEMENT_ORDER.length) % ELEMENT_ORDER.length];
  }

  function normalizeBlocks(rawBlocks) {
    const usedIDs = new Set();
    return (Array.isArray(rawBlocks) ? rawBlocks : []).map(function (block, index) {
      let id = block && block.id != null ? String(block.id) : "block-" + (index + 1);
      if (!id || usedIDs.has(id)) id = "block-" + (index + 1) + "-" + Math.random().toString(36).slice(2, 8);
      usedIDs.add(id);
      const type = normalizeType(block && block.type);
      const normalized = {
        id: id,
        type: type,
        text: String(block && block.text != null ? block.text : "").replace(/\r/g, "")
      };
      if (type === "character" && block && block.dual) normalized.dual = true;
      if (block && block.rev != null) normalized.rev = String(block.rev);
      return normalized;
    });
  }

  function normalizeSnapshot(raw, index) {
    if (!raw || typeof raw !== "object") return null;
    const blocks = normalizeBlocks(raw.blocks);
    if (!blocks.length) return null;
    return {
      id: raw.id != null ? String(raw.id) : "snapshot-" + (index + 1),
      name: String(raw.name || "Snapshot").slice(0, 200),
      createdAt: String(raw.createdAt || new Date().toISOString()),
      title: String(raw.title || "Untitled Screenplay").slice(0, 300),
      author: String(raw.author || "").slice(0, 300),
      basedOn: String(raw.basedOn || "").slice(0, 300),
      contact: String(raw.contact || "").slice(0, 1000),
      draftDate: String(raw.draftDate || "").slice(0, 100),
      pageSize: normalizePageSize(raw.pageSize),
      revisions: normalizeRevisions(raw.revisions),
      activeRevisionId: raw.activeRevisionId != null ? String(raw.activeRevisionId) : null,
      lockedPages: normalizeLockedPages(raw.lockedPages),
      blocks: blocks
    };
  }

  function normalizeProject(input) {
    const source = input && typeof input === "object" ? input : {};
    const blocks = normalizeBlocks(source.blocks);
    if (!blocks.length) blocks.push({ id: "block-1", type: "scene", text: "" });

    const snapshots = (Array.isArray(source.snapshots) ? source.snapshots : [])
      .map(normalizeSnapshot)
      .filter(Boolean)
      .slice(-50);

    return {
      app: "Draftlight",
      version: VERSION,
      title: String(source.title || "Untitled Screenplay").slice(0, 300),
      author: String(source.author || "").slice(0, 300),
      basedOn: String(source.basedOn || "").slice(0, 300),
      contact: String(source.contact || "").slice(0, 1000),
      draftDate: String(source.draftDate || "").slice(0, 100),
      pageSize: normalizePageSize(source.pageSize),
      revisions: normalizeRevisions(source.revisions),
      activeRevisionId: source.activeRevisionId != null ? String(source.activeRevisionId) : null,
      lockedPages: normalizeLockedPages(source.lockedPages),
      blocks: blocks,
      snapshots: snapshots,
      updatedAt: new Date().toISOString()
    };
  }

  function createEmptyProject(idFactory) {
    const makeID = typeof idFactory === "function" ? idFactory : function () { return "block-1"; };
    return normalizeProject({
      title: "Untitled Screenplay",
      author: "",
      blocks: [{ id: makeID(), type: "scene", text: "" }]
    });
  }

  // Fountain is the plain-text screenplay format shared by Highland,
  // Slugline, WriterSolo and others. Exporting it keeps a script readable
  // and portable outside Draftlight.
  const FOUNTAIN_SCENE = /^(INT|EXT|EST|INT\.\/EXT|I\/E)([. ]|$)/i;

  function buildFountain(project) {
    const blocks = project && Array.isArray(project.blocks) ? project.blocks : [];
    const out = [];
    const title = cleanExportText(project && project.title);
    const author = cleanExportText(project && project.author);
    const basedOn = cleanExportText(project && project.basedOn);
    const contact = String((project && project.contact) || "").trim();
    const draftDate = cleanExportText(project && project.draftDate);
    if (title) out.push("Title: " + title);
    if (author) out.push("Author: " + author);
    if (basedOn) out.push("Source: " + basedOn);
    if (draftDate) out.push("Draft date: " + draftDate);
    const activeRevision = revisionByID(project && project.revisions, project && project.activeRevisionId);
    if (activeRevision) {
      out.push("Revision: " + activeRevision.color + (activeRevision.date ? " — " + activeRevision.date : ""));
    }
    if (contact) {
      const contactLines = contact.split("\n").map(function (line) { return line.trim(); }).filter(Boolean);
      if (contactLines.length) {
        out.push("Contact: " + contactLines[0]);
        contactLines.slice(1).forEach(function (line) { out.push("    " + line); });
      }
    }
    if (out.length) out.push("");

    let previousType = "";
    blocks.forEach(function (block) {
      const type = normalizeType(block && block.type);
      const text = displayText(block);
      if (!text) return;
      const glued = (type === "dialogue" || type === "parenthetical") &&
        (previousType === "character" || previousType === "parenthetical" || previousType === "dialogue");
      if (out.length && out[out.length - 1] !== "" && !glued) out.push("");
      if (type === "transition") out.push("> " + text);
      else if (type === "scene" && !FOUNTAIN_SCENE.test(text)) out.push("." + text);
      else if (type === "character" && block.dual) out.push(text + " ^");
      else out.push(text);
      previousType = type;
    });

    return out.join("\n") + "\n";
  }

  function parseFountain(text) {
    const lines = String(text == null ? "" : text).replace(/\r/g, "").split("\n");
    const titleKeys = ["title", "credit", "author", "authors", "source", "draft date", "contact", "copyright", "notes", "revision"];
    let title = "";
    let author = "";
    let basedOn = "";
    let contact = "";
    let draftDate = "";
    let index = 0;

    while (index < lines.length) {
      const match = lines[index].match(/^([A-Za-z][A-Za-z ]*):\s*(.*)$/);
      if (!match || titleKeys.indexOf(match[1].trim().toLowerCase()) < 0) break;
      const key = match[1].trim().toLowerCase();
      const continuation = [];
      index += 1;
      while (index < lines.length && /^\s+\S/.test(lines[index])) {
        continuation.push(lines[index].trim());
        index += 1;
      }
      const value = [match[2].trim()].concat(continuation).filter(Boolean).join("\n");
      if (key === "title") title = value;
      if (key === "author" || key === "authors") author = value;
      if (key === "source") basedOn = value;
      if (key === "contact") contact = value;
      if (key === "draft date") draftDate = value;
    }

    const blocks = [];
    let inDialogue = false;

    function push(type, value, extra) {
      const cleaned = cleanExportText(value);
      if (!cleaned) return;
      const last = blocks[blocks.length - 1];
      if (last && last.type === type && (type === "action" || type === "dialogue") && inDialogue === (type === "dialogue")) {
        last.text += " " + cleaned;
        return;
      }
      const block = { type: type, text: cleaned };
      if (extra && extra.dual) block.dual = true;
      blocks.push(block);
    }

    for (; index < lines.length; index += 1) {
      const raw = lines[index];
      const line = raw.trim();
      if (!line) {
        inDialogue = false;
        continue;
      }
      const nextLine = index + 1 < lines.length ? lines[index + 1].trim() : "";

      if (line.charAt(0) === "." && line.charAt(1) !== "." && line.charAt(1) !== " ") {
        push("scene", line.slice(1));
        inDialogue = false;
      } else if (FOUNTAIN_SCENE.test(line) && line === line.toUpperCase()) {
        push("scene", line);
        inDialogue = false;
      } else if (line.charAt(0) === ">" && line.charAt(line.length - 1) !== "<") {
        push("transition", line.slice(1));
        inDialogue = false;
      } else if (!inDialogue && (/^[A-Z][A-Z ]*TO:$/.test(line) || /^(FADE IN:|FADE OUT\.?|FADE TO BLACK\.?)$/.test(line))) {
        push("transition", line);
        inDialogue = false;
      } else if (inDialogue && line.charAt(0) === "(") {
        blocks.push({ type: "parenthetical", text: line });
      } else if (!inDialogue && nextLine &&
        (line.charAt(0) === "@" || (/[A-Za-z]/.test(line) && line === line.toUpperCase() && line.length <= 60))) {
        push("character", line.replace(/^@/, "").replace(/\s*\^$/, ""), { dual: /\^\s*$/.test(line) });
        inDialogue = true;
      } else if (inDialogue) {
        push("dialogue", line);
      } else {
        push("action", line);
      }
    }

    return { title: title, author: author, basedOn: basedOn, contact: contact, draftDate: draftDate, blocks: blocks };
  }

  function characterNames(blocks) {
    const entries = new Map();
    (Array.isArray(blocks) ? blocks : []).forEach(function (block, index) {
      if (normalizeType(block && block.type) !== "character") return;
      const name = displayText(block).replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (!name) return;
      const entry = entries.get(name) || { name: name, count: 0, last: index };
      entry.count += 1;
      entry.last = index;
      entries.set(name, entry);
    });
    return Array.from(entries.values())
      .sort(function (a, b) { return b.count - a.count || b.last - a.last; })
      .map(function (entry) { return entry.name; });
  }

  function sceneLocations(blocks) {
    const seen = new Map();
    (Array.isArray(blocks) ? blocks : []).forEach(function (block, index) {
      if (normalizeType(block && block.type) !== "scene") return;
      const heading = displayText(block);
      const match = heading.match(/^(?:INT\.|EXT\.|INT\.\/EXT\.|I\/E)\s+(.+?)(?:\s+-\s+.*)?$/);
      if (!match) return;
      const location = match[1].trim();
      if (location) seen.set(location, index);
    });
    return Array.from(seen.entries())
      .sort(function (a, b) { return b[1] - a[1]; })
      .map(function (entry) { return entry[0]; });
  }

  // Renames a character everywhere. Matches the base name ignoring
  // extensions like (V.O.) and preserves each block's extension.
  // Returns { blocks, count } with a fresh block array.
  function renameCharacter(blocks, oldName, newName) {
    const from = cleanExportText(oldName).toUpperCase().replace(/\s*\([^)]*\)\s*$/, "").trim();
    const to = cleanExportText(newName).toUpperCase().replace(/\s*\([^)]*\)\s*$/, "").trim();
    let count = 0;
    const renamed = (Array.isArray(blocks) ? blocks : []).map(function (block) {
      if (!from || !to || normalizeType(block && block.type) !== "character") return block;
      const text = displayText(block);
      const extensionMatch = text.match(/\s*(\([^)]*\))\s*$/);
      const base = text.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (base !== from) return block;
      count += 1;
      const copy = Object.assign({}, block);
      copy.text = to + (extensionMatch ? " " + extensionMatch[1] : "");
      return copy;
    });
    return { blocks: renamed, count: count };
  }

  function sanitizeFilename(value) {
    const cleaned = String(value || "screenplay")
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
      .replace(/\s+/g, " ")
      .replace(/^[.\s-]+|[.\s-]+$/g, "")
      .slice(0, 120);
    return cleaned || "screenplay";
  }

  return Object.freeze({
    VERSION: VERSION,
    PAGE_LINES: PAGE_LINES,
    PAGE_SIZES: PAGE_SIZES,
    normalizePageSize: normalizePageSize,
    ELEMENT_ORDER: ELEMENT_ORDER,
    ELEMENTS: ELEMENTS,
    PDF_X: PDF_X,
    WRAP_WIDTH: WRAP_WIDTH,
    normalizeType: normalizeType,
    cleanExportText: cleanExportText,
    displayText: displayText,
    wrapText: wrapText,
    layoutScript: layoutScript,
    getStats: getStats,
    escapeXML: escapeXML,
    buildFDX: buildFDX,
    fdxTypeToInternal: fdxTypeToInternal,
    nextTypeAfterEnter: nextTypeAfterEnter,
    cycleType: cycleType,
    normalizeProject: normalizeProject,
    createEmptyProject: createEmptyProject,
    sanitizeFilename: sanitizeFilename,
    buildFountain: buildFountain,
    parseFountain: parseFountain,
    characterNames: characterNames,
    sceneLocations: sceneLocations,
    dualGroups: dualGroups,
    dualColumns: dualColumns,
    renameCharacter: renameCharacter,
    REVISION_COLORS: REVISION_COLORS,
    revisionColorAt: revisionColorAt,
    makeRevision: makeRevision,
    normalizeRevisions: normalizeRevisions,
    normalizeLockedPages: normalizeLockedPages,
    revisionByID: revisionByID,
    lockPages: lockPages
  });
});
