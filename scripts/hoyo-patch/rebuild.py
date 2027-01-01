"""Rebuild the pinned x64 patch reader. Normal builds and tests use the offline binary."""

import argparse
import hashlib
from pathlib import Path
import subprocess
import tarfile
import tempfile
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
SOURCES = {
    "HDiffPatch": ("sisong/HDiffPatch", "v5.1.3", "435c46447e7a1ace0327b67da2ec50a06e7f02d19960a182b493ff2e3f91c2b0"),
    "zstd": ("facebook/zstd", "v1.5.7", "37d7284556b20954e56e1ca85b80226768902e2edabd3b649e9e72c0c9012ee3"),
    "lzma": ("ip7z/7zip", "26.00", "07eafed75d661282d402dc2a3edf17e1dbb36fb813f4fbf5a2bad4f6b722aed5"),
    "zlib": ("madler/zlib", "v1.3.2", "b99a0b86c0ba9360ec7e78c4f1e43b1cbdf1e6936c8fa0f6835c0cd694a495a1"),
    "bzip2": ("libarchive/bzip2", "bzip2-1.0.8", "db106b740252669664fd8f3a1c69fe7f689d5cd4b132f82ba82b9afba27627df"),
}


def unpack(name, cache, work):
    repo, tag, digest = SOURCES[name]
    path = cache / (name + ".tar.gz")
    if not path.exists():
        with urlopen(f"https://codeload.github.com/{repo}/tar.gz/refs/tags/{tag}", timeout=180) as response:
            path.write_bytes(response.read())
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected archive: {path}")
    with tarfile.open(path) as archive:
        for entry in archive:
            if not entry.isfile() or not entry.name.endswith((".c", ".h", "/LICENSE")):
                continue
            entry.name = entry.name.split("/", 1)[1]
            archive.extract(entry, work / name, filter="data")


def build(zig, cache, work):
    if subprocess.check_output([zig, "version"], text=True).strip() != "0.14.1":
        raise ValueError("Use Zig 0.14.1")
    cache.mkdir(parents=True, exist_ok=True)
    for name in SOURCES:
        unpack(name, cache, work)

    # The upstream SFX path bounds reads only for positive offsets. Also bound
    # the first entry of a shared archive, which may have trailing siblings.
    original = (work / "HDiffPatch/hpatchz.c").read_text(encoding="utf-8")
    guard = "if (diffDataOffset>0){ //run sfx"
    if original.count(guard) != 2:
        raise ValueError("Review the upstream file input boundary")
    bounded = original.replace(guard, "if (diffDataSize>0){ // bounded file input", 1)
    (work / "bounded_hpatch.c").write_text(bounded, encoding="utf-8")
    (work / "patch-range.c").write_bytes((HERE / "patch-range.c").read_bytes())
    flags = [
        "-D_IS_NEED_MAIN=0", "-D_IS_NEED_CMDLINE=0", "-D_IS_NEED_DIR_DIFF_PATCH=0",
        "-D_IS_NEED_VCDIFF=0", "-D_IS_NEED_BSDIFF=0", "-D_IS_USED_MULTITHREAD=0",
        "-D_IS_NEED_DEFAULT_ChecksumPlugin=0", "-D_ChecksumPlugin_crc32", "-D_ChecksumPlugin_fadler64",
        "-D_IS_USED_WIN32_UTF8_WAPI=1", "-D_IS_NEED_PRINT_PROGRESS=0", "-DZ7_ST", "-DZSTD_DISABLE_ASM",
        "-include", "share.h", "-I.", "-IHDiffPatch", "-Izstd/lib", "-Ilzma/C", "-Izlib", "-Ibzip2",
    ]
    files = [
        "patch-range.c", "HDiffPatch/file_for_patch.c", "HDiffPatch/libHDiffPatch/HPatch/patch.c",
        "HDiffPatch/libHDiffPatch/HDiff/private_diff/limit_mem_diff/adler_roll.c",
        "lzma/C/LzmaDec.c", "lzma/C/Lzma2Dec.c",
        *["zstd/lib/common/" + f + ".c" for f in ("debug", "entropy_common", "error_private",
                                                  "fse_decompress", "xxhash", "zstd_common")],
        *["zstd/lib/decompress/" + f + ".c" for f in ("huf_decompress", "zstd_ddict",
                                                      "zstd_decompress", "zstd_decompress_block")],
        *["zlib/" + f + ".c" for f in ("adler32", "crc32", "inffast", "inflate", "inftrees", "zutil")],
        *["bzip2/" + f + ".c" for f in ("blocksort", "bzlib", "compress", "crctable",
                                         "decompress", "huffman", "randtable")],
    ]
    exe = "KevinPatch.exe"
    subprocess.run([zig, "cc", "-target", "x86_64-windows-gnu", "-municode", "-O2", "-DNDEBUG",
                    "-fno-ident", "-ffunction-sections", "-fdata-sections", "-s", "-o", exe,
                    *flags, *files], cwd=work, check=True)
    binary = (work / exe).read_bytes()
    notices = ["KevinPatch - HDiffPatch with offset-zero range bounds enabled in the file patcher."]
    for name, (repo, tag, _) in SOURCES.items():
        license_text = ("LzmaDec and Lzma2Dec: Igor Pavlov, public domain." if name == "lzma"
                        else (work / name / "LICENSE").read_text(encoding="utf-8"))
        notice = "\n".join(line.rstrip() for line in license_text.strip().splitlines())
        notices.append(f"https://github.com/{repo}/tree/{tag}\n{notice}")
    (HERE / "KevinPatch.NOTICE.txt").write_text("\n\n".join(notices) + "\n", encoding="utf-8", newline="\n")
    (HERE / exe).write_bytes(binary)
    print(exe, hashlib.sha256(binary).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--zig", default="zig")
    parser.add_argument("--cache", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="kl-patch-build-") as folder:
        build(args.zig, args.cache or Path(folder), Path(folder))
