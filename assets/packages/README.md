# Larry 0.3.0

A fast, keyboard-first, dark-mode PDF reader for Windows 10/11 and Linux (64-bit).
Install steps for every system are in the main [README](../../README.md#install).

**Downloads**
- `linux/Larry_0.3.0_amd64.deb`: Linux Mint / Ubuntu / Debian.
- `linux/Larry-0.3.0-1.x86_64.rpm`: Fedora.
- `Larry_0.3.0_x64_en-US.msi`: installer (Start menu shortcut, opens PDFs). Recommended.
- `Larry_0.3.0_x64_portable.exe`: run without installing. Put an empty `portable.txt` next to it to keep data beside the exe.

Needs Microsoft Edge WebView2 (already part of Windows 10/11). The files are not code-signed, so Windows SmartScreen may warn on first run: choose "More info" → "Run anyway".

**Highlights**
- Dark / sepia / light reading, also applied to the page itself
- Click any word for an offline WordNet definition that fits the sentence
- Optional AI assistant (Gemini, Groq, OpenRouter, OmniRoute, Anthropic) with clickable `[p. N]` citations; API keys stay in the system keychain (Windows Credential Manager, GNOME Keyring or KWallet)
- Keyboard-first: Ctrl+K command palette, `?` cheat sheet, remappable keys
- Tabs, find, contents, go-to-page, two-page view, Markdown export

**SHA-256**
- MSI: `d299f7e12b7745b667842615cfe6ddbf92d9a2c9f425a866b158a0e22eba4802`
- Portable exe: `337fae185de4c64da5ea1e54e18dec7b33d818bb6cb3007af201b772e9b5b3b5`
- Linux packages: see `linux/SHA256SUMS`
