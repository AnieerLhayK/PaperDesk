"""Extract caption-aligned PDF figure rectangles and a translation source with figure anchors."""
import json
import re
import sys

import fitz

CAPTION = re.compile(r"^\s*(?:Fig\.|Figure)\s*(\d+)[.:](?:\s|$)", re.I)


def extract(file, overrides):
    result = {"figures": {}, "sources": {}}
    with fitz.open(file) as doc:
        for page in doc:
            number = page.number + 1
            lines = [
                (fitz.Rect(line["bbox"]), "".join(span["text"] for span in line["spans"]))
                for block in page.get_text("dict", flags=fitz.TEXTFLAGS_DICT)["blocks"]
                for line in block.get("lines", [])
            ]
            images = [fitz.Rect(i["bbox"]) for i in page.get_image_info()]
            graphics = images[:]
            if hasattr(page, "cluster_drawings"):
                graphics.extend(r for r in page.cluster_drawings(x_tolerance=4, y_tolerance=4)
                                if r.width >= 20 and r.height >= 18)
            figures = []
            captions = []
            for index, (box, text) in enumerate(lines):
                match = CAPTION.match(text)
                if match:
                    captions.append((index, box, int(match[1])))
            for index, caption, label in captions:
                manual = overrides.get(str(label))
                if manual and number == manual[0]:
                    rect = fitz.Rect(manual[1:])
                else:
                    previous = max((c.y1 for _, c, _ in captions if c.y1 < caption.y0 and
                                    abs(c.x0 - caption.x0) < 45), default=0)
                    column = page.rect.width / 2
                    centered = caption.width >= column * 0.93 and caption.x0 > column * 0.65 and caption.x0 < column
                    left, right = (0, page.rect.width) if caption.width > column or centered else (
                        (0, column) if caption.x0 < column else (column, page.rect.width)
                    )
                    panels = [r for r in graphics if r.y1 <= caption.y0 + 1 and r.y0 > previous and
                              left <= r.x0 + 2 and r.x1 <= right + 2 and
                              r.width * r.height >= 80 and caption.y0 - r.y1 < 470]
                    if not panels or caption.y0 - max(r.y1 for r in panels) > 80:
                        continue
                    rect = fitz.Rect(panels[0])
                    for panel in panels[1:]:
                        rect |= panel
                    rect = fitz.Rect(rect.x0-3, rect.y0-3, rect.x1+3, caption.y0-2)
                rect &= page.rect
                if rect.is_empty:
                    continue
                figures.append((index, rect, label))
            before = {index: label for index, _, label in figures}
            parts = []
            for index, (box, text) in enumerate(lines):
                if index in before:
                    parts.append(f"\n[[FIG:{before[index]}]]\n")
                elif any(rect.contains(fitz.Point((box.x0+box.x1)/2, (box.y0+box.y1)/2))
                         for _, rect, _ in figures):
                    continue
                parts.append(text)
            if figures:
                result["figures"][number] = [
                    {"label": label, "rect": [rect.x0/page.rect.width, rect.y0/page.rect.height,
                                               rect.width/page.rect.width, rect.height/page.rect.height]}
                    for _, rect, label in figures
                ]
            result["sources"][number] = "\n".join(parts)
    return result


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    overrides = json.load(open(sys.argv[2], encoding="utf-8-sig")) if len(sys.argv) > 2 else {}
    print(json.dumps(extract(sys.argv[1], overrides), ensure_ascii=False))
