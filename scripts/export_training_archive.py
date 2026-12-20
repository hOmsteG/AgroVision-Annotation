"""Create private, aligned preview pairs from registered training imagery."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
import rasterio
from rasterio.enums import Resampling


def object_path(archive, digest):
    return archive / "_objects" / digest[:2] / digest


def verify(path, expected):
    with path.open("rb") as data:
        if hashlib.file_digest(data, "sha256").hexdigest() != expected:
            raise ValueError(f"Archive object hash mismatch: {expected}")
    return path


def preview(path):
    with rasterio.open(path, driver="GTiff") as src:
        names = {name.upper(): index for index, name in enumerate(src.descriptions, 1) if name}
        indexes = [names.get(short, names.get(long)) for short, long in
                   (("B04", "RED"), ("B03", "GREEN"), ("B02", "BLUE"))]
        if any(i is None for i in indexes):
            raise ValueError("Archive image has no identified RGB bands")
        scale = min(1, 768 / max(src.height, src.width))
        height, width = max(1, round(src.height * scale)), max(1, round(src.width * scale))
        data = src.read(indexes, out_shape=(3, height, width), masked=True, resampling=Resampling.bilinear)
        image = np.zeros((height, width, 3), dtype=np.uint8)
        for i, band in enumerate(data):
            usable = (~np.ma.getmaskarray(band)) & np.isfinite(band.data)
            if usable.any():
                low, high = np.percentile(band.data[usable], [2, 98])
                image[..., i][usable] = np.clip(
                    (band.data[usable] - low) * (255 / max(high - low, 1e-6)), 0, 255
                ).astype(np.uint8)
        return Image.fromarray(image), (width / src.width, height / src.height)


def rings(path, suffix, scene):
    if suffix == ".npz":
        with np.load(path, allow_pickle=False) as data:
            kinds, lengths, vertices = (data[k] for k in ("kinds", "lengths", "vertices"))
        if len(kinds) != len(lengths) or lengths.sum() != len(vertices) or np.any(lengths < 3):
            raise ValueError("Invalid archived polygon rings")
        for kind, points in zip(kinds, np.split(vertices, lengths.cumsum()[:-1]), strict=True):
            yield points, (125, 224, 147) if kind == 1 else (255, 204, 113), None
        return
    if suffix != ".json":
        raise ValueError(f"Unsupported archive annotation: {suffix}")
    record = json.loads(path.read_bytes())
    if "images" in record:
        record = next(item for item in record["images"] if str(item["id"]) == scene)
    colors = {"field": (255, 211, 120), "trees": (146, 206, 185), "water": (109, 200, 243),
              "cloud": (239, 248, 255), "cloud_shadow": (177, 162, 223),
              "road": (200, 159, 247), "railway": (200, 159, 247), "buildings": (251, 144, 125),
              "meadow": (187, 219, 124), "uncultivated_field": (226, 185, 231),
              "mountain": (199, 148, 106), "uncertain": (239, 181, 138)}
    for polygon in record["polygons"]:
        color = colors.get(polygon["label"], (153, 209, 182))
        yield polygon["points"], color, polygon.get("stroke_width")
        for hole in polygon.get("holes", []):
            yield hole, color, None


def export(archive, output):
    catalogue = json.loads((archive / "catalogue.json").read_bytes())
    output.mkdir(parents=True, exist_ok=True)
    index = []
    for scene in catalogue["scenes"]:
        versions = {}
        for entry in scene["history"]:
            version = versions.setdefault(entry["label_sha256"], {"runs": set(), "roles": set()})
            version["runs"].add(entry["run"])
            version["roles"].add(entry["role"])
        suffixes = {a["sha256"]: a["suffix"] for a in scene["annotations"]}
        source = scene["sources"][0]
        for annotation, history in sorted(versions.items()):
            original = scene["image_sha256"]
            key = hashlib.sha256(f"{scene['id']}|{original}|{annotation}".encode()).hexdigest()[:32]
            folder = output / key
            paths = [folder / f"{kind}.jpg" for kind in ("original", "annotated")]
            # The older JPEG previews did not draw marker paths or all manual classes.
            revision = folder / "preview-v2"
            if not all(path.is_file() for path in paths) or (
                suffixes[annotation] == ".json" and not revision.is_file()
            ):
                raster = verify(object_path(archive, original), original)
                label = verify(object_path(archive, annotation), annotation)
                image, (scale_x, scale_y) = preview(raster)
                annotated = image.copy()
                canvas = ImageDraw.Draw(annotated)
                for vertices, color, stroke_width in rings(label, suffixes[annotation], scene["id"]):
                    points = [(float(x) * scale_x, float(y) * scale_y) for x, y in vertices]
                    if stroke_width is not None and len(points) >= 2:
                        width = max(1, round(float(stroke_width) * min(scale_x, scale_y)))
                        canvas.line(points, fill=(19, 27, 23), width=width + 2)
                        canvas.line(points, fill=color, width=width)
                    elif len(points) >= 3:
                        edge = [*points, points[0]]
                        canvas.line(edge, fill=(19, 27, 23), width=3)
                        canvas.line(edge, fill=color, width=1)
                folder.mkdir(exist_ok=True)
                for path, result in zip(paths, (image, annotated), strict=True):
                    temporary = path.with_suffix(".part")
                    result.save(temporary, format="JPEG", quality=88, subsampling=0)
                    temporary.replace(path)
                revision.touch()
            thumbnail = folder / "thumbnail.jpg"
            if not thumbnail.is_file() or thumbnail.stat().st_mtime_ns < paths[1].stat().st_mtime_ns:
                with Image.open(paths[1]) as small:
                    small.thumbnail((240, 240), Image.Resampling.LANCZOS)
                    temporary = thumbnail.with_suffix(".part")
                    small.save(temporary, format="JPEG", quality=79)
                    temporary.replace(thumbnail)
            index.append(dict(id=key, name=scene["id"], collection=source["collection"],
                              date=source.get("date"), runs=sorted(history["runs"]),
                              roles=sorted(history["roles"])))
    index.sort(key=lambda record: (record["collection"], record["name"], record["id"]))
    grids = {json.dumps(scene["grid"], sort_keys=True) for scene in catalogue["scenes"]}
    training_grids = {json.dumps(scene["grid"], sort_keys=True) for scene in catalogue["scenes"]
                      if any(entry["role"] == "train" for entry in scene["history"])}
    temporary = output / "index.part.json"
    temporary.write_text(json.dumps(dict(scenes=index, grids=len(grids),
                                        training_grids=len(training_grids)), ensure_ascii=False), encoding="utf-8")
    temporary.replace(output / "index.json")
    return len(index)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--runtime", type=Path, default=Path("runtime"))
    args = parser.parse_args()
    print(export(args.archive, args.runtime / "training-archive"))
