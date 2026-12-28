#define UNICODE
#include <windows.h>
#include <wchar.h>

int WINAPI WinMain(HINSTANCE h, HINSTANCE prev, LPSTR args, int show) {
    wchar_t root[MAX_PATH], exe[MAX_PATH], *last;
    wchar_t command[] = L"pythonw.exe -I -B -m ultron.desk_app";
    DWORD size = GetModuleFileNameW(NULL, root, MAX_PATH);
    if (!size || size >= MAX_PATH || !(last = wcsrchr(root, L'\\'))) goto fail;
    *last = 0;
    if (wcslen(root)+24 >= MAX_PATH) goto fail;
    wcscpy(exe, root);
    wcscat(exe, L"\\runtime\\pythonw.exe");
    STARTUPINFOW si = {sizeof(si)};
    PROCESS_INFORMATION pi = {0};
    if (!CreateProcessW(exe, command, NULL, NULL, FALSE, 0, NULL, root, &si, &pi)) goto fail;
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return 0;
fail:
    MessageBoxW(NULL, L"Extract the complete ZIP to a short path, then run Check JARVIS.cmd.", L"JARVIS", MB_ICONERROR);
    return 1;
}
