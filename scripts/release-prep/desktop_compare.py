"""Compare two signed desktop app ZIPs (Panels-mac-arm64.zip): a build that a check tested (for
example a staging push run) and the build that a main run published. Lists every file that differs.
Inside app.asar it compares each packed file by its bytes, so the result names the files that differ
(expected: only package.json, which holds the version). Info.plist differences are printed as lines.
Differences in Mach-O binaries and CodeResources of equal size are code signatures.
Get the ZIPs with: gh run download <run> -n panels-desktop-mac-release, or gh release download desktop-v<version>.
Usage: python3 -I desktop_compare.py TESTED_ZIP PUBLISHED_ZIP OUT_JSON"""
import difflib, json, struct, sys, zipfile

tested_zip, published_zip, out = sys.argv[1:4]
A, B = zipfile.ZipFile(tested_zip), zipfile.ZipFile(published_zip)
files = lambda z: {i.filename: i for i in z.infolist() if not i.is_dir()}
FA, FB = files(A), files(B)

def asar_files(data):
    """name -> bytes for every packed file (unpacked files are listed with None)."""
    header_size = struct.unpack_from("<I", data, 4)[0]
    json_size = struct.unpack_from("<I", data, 12)[0]
    header = json.loads(data[16:16 + json_size])
    base = 8 + header_size
    found = {}
    def walk(node, prefix):
        for name, entry in node.get("files", {}).items():
            path = prefix + name
            if "files" in entry:
                walk(entry, path + "/")
            elif entry.get("unpacked"):
                found[path] = None
            elif "offset" in entry:
                start = base + int(entry["offset"])
                found[path] = data[start:start + int(entry["size"])]
    walk(header, "")
    return found

result = {"tested": tested_zip, "published": published_zip,
          "only_in_tested": sorted(set(FA) - set(FB)), "only_in_published": sorted(set(FB) - set(FA)),
          "same_size_different_bytes": [], "different_size": []}
for name in sorted(set(FA) & set(FB)):
    a, b = FA[name], FB[name]
    if a.CRC == b.CRC and a.file_size == b.file_size:
        continue
    (result["same_size_different_bytes"] if a.file_size == b.file_size else result["different_size"]).append(name)
asar = next((n for n in FA if n.endswith("Contents/Resources/app.asar")), None)
if asar and asar in FB:
    xa, xb = asar_files(A.read(asar)), asar_files(B.read(asar))
    result["asar_files"] = len(xa)
    result["asar_only_in_one"] = sorted(set(xa) ^ set(xb))
    result["asar_files_that_differ"] = sorted(n for n in set(xa) & set(xb) if xa[n] != xb[n])
    result["asar_package_json_lines"] = [l for l in difflib.unified_diff(
        (xa.get("package.json") or b"").decode().splitlines(), (xb.get("package.json") or b"").decode().splitlines(),
        lineterm="", n=0) if l[:1] in "+-" and l[:3] not in ("+++", "---")]
plist = next((n for n in FA if n.endswith(".app/Contents/Info.plist") and n.count(".app/") == 1), None)
if plist and plist in FB:
    result["info_plist_lines"] = [l for l in difflib.unified_diff(
        A.read(plist).decode().splitlines(), B.read(plist).decode().splitlines(), lineterm="", n=0)
        if l[:1] in "+-" and l[:3] not in ("+++", "---")]
result["app_code_equal"] = (not result["only_in_tested"] and not result["only_in_published"]
                            and result.get("asar_files_that_differ", ["?"]) in ([], ["package.json"]))
json.dump(result, open(out, "w"), indent=1)
print(json.dumps({k: v for k, v in result.items() if k != "same_size_different_bytes"}, indent=1))
print(len(result["same_size_different_bytes"]), "files of equal size differ (signatures, versions)")
