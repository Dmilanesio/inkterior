#!/usr/bin/env python3
"""Build the double-click, fully offline Draftlight.html file."""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"


def read(name: str) -> str:
    return (SRC / name).read_text(encoding="utf-8")


def inline_script(source: str) -> str:
    # Prevent a JavaScript string from accidentally closing the HTML script element.
    source = re.sub(r"</script", r"<\\/script", source, flags=re.IGNORECASE)
    # Source maps are unnecessary in the portable app and must not trigger lookups.
    source = re.sub(r"^//# sourceMappingURL=.*$", "", source, flags=re.MULTILINE)
    return source


def main() -> None:
    html = read("template.html")
    replacements = {
        "/*__STYLES__*/": read("styles.css"),
        "/*__CORE__*/": inline_script(read("core.js")),
        "/*__JSPDF__*/": inline_script(read("vendor/jspdf.umd.min.js")),
        "/*__BRIDGE__*/": inline_script(read("tauri-bridge.js")),
        "/*__APP__*/": inline_script(read("app.js")),
    }
    for marker, content in replacements.items():
        if marker not in html:
            raise RuntimeError(f"Missing template marker: {marker}")
        html = html.replace(marker, content)

    if "/*__" in html:
        raise RuntimeError("An unresolved template marker remains")

    output = ROOT / "Draftlight.html"
    output.write_text(html, encoding="utf-8")
    print(f"Built {output} ({output.stat().st_size:,} bytes)")

    # Tauri serves a frontend directory; the whole app is one file.
    tauri_dist = ROOT / "tauri-dist"
    tauri_dist.mkdir(exist_ok=True)
    (tauri_dist / "index.html").write_text(html, encoding="utf-8")
    print(f"Built {tauri_dist / 'index.html'}")


if __name__ == "__main__":
    main()
