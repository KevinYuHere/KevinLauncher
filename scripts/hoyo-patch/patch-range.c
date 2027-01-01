// Single-file patch entry point. The decoder and its bounded stream are from
// sisong/HDiffPatch, built by rebuild.py with no directory or CLI dispatcher.
#include <errno.h>
#include <wchar.h>
#include "bounded_hpatch.c"

static int position(const wchar_t *text, hpatch_StreamPos_t *value) {
    if (!*text || wcsspn(text, L"0123456789") != wcslen(text)) return 0;
    errno = 0;
    *value = wcstoull(text, NULL, 10);
    return errno != ERANGE;
}

int wmain(int argc, wchar_t **argv) {
    hpatch_StreamPos_t start = 0, length = 0;
    // No range means the downloader already supplied a standalone patch file.
    if (argc != 4 && (argc != 6 || !position(argv[4], &start) || !position(argv[5], &length) || !length))
        return HPATCH_OPTIONS_ERROR;

    char *files[3 * hpatch_kPathMaxSize / sizeof(char *)];
    if (!_wFileNames_to_utf8((const wchar_t **)(argv + 1), 3, files, sizeof(files)))
        return HPATCH_OPTIONS_ERROR;
    TPatchChecksumSet checks = { NULL, hpatch_FALSE, hpatch_TRUE, hpatch_TRUE, hpatch_FALSE };
    return hpatch(files[0], files[1], files[2], hpatch_FALSE, 8 * 1024 * 1024,
                  start, length, &checks, 1, 1);
}
