"""Extract caption-aligned PDF figure rectangles."""
import json
import re
import sys

import pymupdf as fitz

CAPTION = re.compile(r"^\s*(?:Fig\.|Figure)\s*(\d+)[.:](?:\s|$)", re.I)


def extract(file):
    result = {}
    with fitz.open(file) as doc:
        for page in doc:
            if page.rotation:
                continue
            number = page.number + 1
            lines = [
                (fitz.Rect(line["bbox"]), "".join(span["text"] for span in line["spans"]))
                for block in page.get_text("dict", flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)["blocks"]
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
                if match and len(match[1]) <= 6:
                    captions.append((index, box, int(match[1])))
            for index, caption, label in captions:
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
            if figures:
                result[number] = [
                    {"label": label, "rect": [rect.x0/page.rect.width, rect.y0/page.rect.height,
                                               rect.width/page.rect.width, rect.height/page.rect.height]}
                    for _, rect, label in figures
                ]
    return result


if __name__ == "__main__":
    print(json.dumps(extract(sys.argv[1])))
